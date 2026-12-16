import type { Redis } from "ioredis";
import { z } from "zod";

/** Canal pub/sub dos comandos para o serviço `whatsapp`; os serviços sempre passam o prefixo de ambiente (`valkeyEnvPrefix`). */
export const DEFAULT_WHATSAPP_COMMANDS_CHANNEL = "whatsapp:commands";
export const whatsappCommandsChannel = (prefix?: string) =>
  prefix ? `${prefix}:whatsapp:commands` : DEFAULT_WHATSAPP_COMMANDS_CHANNEL;

/**
 * Canal do harness do E2E (`WHATSAPP_FAKE_SOCKET=1`, só `NODE_ENV=test`): a API publica `scan` e
 * `inbound` e o serviço `whatsapp` em modo falso simula o celular. Nunca existe em produção.
 */
export const DEFAULT_WHATSAPP_TEST_CHANNEL = "whatsapp:test";
export const whatsappTestChannel = (prefix?: string) =>
  prefix ? `${prefix}:whatsapp:test` : DEFAULT_WHATSAPP_TEST_CHANNEL;

/** Telefone no formato E.164 (`+` e 8 a 15 dígitos). */
export const E164 = /^\+[1-9]\d{7,14}$/;

const ref = { workspaceId: z.uuid(), inboxId: z.uuid() };
export const WhatsappCommandSchema = z.discriminatedUnion("type", [
  /** Liga a sessão (mostra QR se ainda não pareada). */
  z.object({ type: z.literal("connect"), ...ref }),
  /** Liga pedindo código de pareamento para o número (E.164). */
  z.object({ type: z.literal("pair"), ...ref, phone: z.string().regex(E164) }),
  /** Desliga a conexão sem apagar a sessão. */
  z.object({ type: z.literal("disconnect"), ...ref }),
  /** Sai do WhatsApp e apaga a sessão da caixa. */
  z.object({ type: z.literal("logout"), ...ref }),
]);
export type WhatsappCommand = z.infer<typeof WhatsappCommandSchema>;

export async function publishWhatsappCommand(
  valkey: Pick<Redis, "publish">,
  command: WhatsappCommand,
  channel = DEFAULT_WHATSAPP_COMMANDS_CHANNEL,
): Promise<void> {
  await valkey.publish(channel, JSON.stringify(WhatsappCommandSchema.parse(command)));
}

/**
 * Assina um canal JSON numa conexão dedicada. Mensagem malformada é ignorada; erro do handler vai
 * para `onError` e não derruba a assinatura. Resolve depois que a assinatura está ativa.
 */
async function subscribeJson<T>(
  valkey: Pick<Redis, "duplicate">,
  schema: z.ZodType<T>,
  handler: (value: T) => void | Promise<void>,
  channel: string,
  onError: (err: unknown) => void,
): Promise<{ close(): Promise<void> }> {
  const sub = valkey.duplicate();
  sub.on("error", onError);
  sub.on("message", (ch: string, raw: string) => {
    if (ch !== channel) return;
    let parsed: T;
    try {
      const result = schema.safeParse(JSON.parse(raw));
      if (!result.success) return;
      parsed = result.data;
    } catch {
      return;
    }
    Promise.resolve()
      .then(() => handler(parsed))
      .catch(onError);
  });
  await sub.subscribe(channel);
  return {
    close: async () => {
      sub.removeAllListeners("message");
      await sub.quit().catch(() => sub.disconnect());
    },
  };
}

/** Assina os comandos para o serviço `whatsapp` (ver `subscribeJson`). */
export function subscribeWhatsappCommands(
  valkey: Pick<Redis, "duplicate">,
  handler: (command: WhatsappCommand) => void | Promise<void>,
  channel = DEFAULT_WHATSAPP_COMMANDS_CHANNEL,
  onError: (err: unknown) => void = () => {},
): Promise<{ close(): Promise<void> }> {
  return subscribeJson(valkey, WhatsappCommandSchema, handler, channel, onError);
}

// --- Envio de mensagens (worker → serviço `whatsapp` → worker) ---

/** Pedidos de envio (worker publica, serviço assina) e respostas (o contrário). */
export const whatsappSendChannel = (prefix?: string) =>
  prefix ? `${prefix}:whatsapp:send` : "whatsapp:send";
export const whatsappSentChannel = (prefix?: string) =>
  prefix ? `${prefix}:whatsapp:sent` : "whatsapp:sent";

/** Id de mensagem do WhatsApp gerado pelo Botbot (hexadecimal maiúsculo, como o do Baileys). */
export const WHATSAPP_MESSAGE_ID = /^[0-9A-F]{8,64}$/;

/**
 * Pedido de envio de uma resposta, já planejada pelo worker (partes, "digitando" e pausas). Os ids
 * das partes vêm prontos e já estão gravados em `messages.external_id`: o eco `fromMe` do celular
 * não vira resposta humana. `readIds`: mensagens do contato a marcar como lidas antes. Depois de
 * `expiresAt` (ms desde a época) o worker já desistiu: o serviço não envia.
 */
export const WhatsappSendRequestSchema = z.object({
  requestId: z.uuid(),
  ...ref,
  /** `externalId` do contato: número E.164 ou `<lid>@lid`. */
  to: z.string().min(1).max(64),
  readIds: z.array(z.string().min(1).max(128)).max(50),
  mediaId: z.uuid().nullable(),
  parts: z
    .array(
      z.object({
        id: z.string().regex(WHATSAPP_MESSAGE_ID),
        text: z.string().max(10_000),
        typingMs: z.number().int().min(0).max(60_000),
        pauseMs: z.number().int().min(0).max(60_000),
      }),
    )
    .min(1)
    .max(50),
  expiresAt: z.number().int(),
});
export type WhatsappSendRequest = z.infer<typeof WhatsappSendRequestSchema>;

/** Por que o serviço não enviou: sem conexão, pedido vencido ou erro do WhatsApp. */
export const WHATSAPP_SEND_FAILURES = ["desconectado", "expirado", "falha"] as const;

/** `progress` a cada parte enviada (renova a espera do worker), depois `done` ou `failed`. */
export const WhatsappSendReplySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("progress"), requestId: z.uuid(), partId: z.string() }),
  z.object({ type: z.literal("done"), requestId: z.uuid() }),
  z.object({
    type: z.literal("failed"),
    requestId: z.uuid(),
    reason: z.enum(WHATSAPP_SEND_FAILURES),
  }),
]);
export type WhatsappSendReply = z.infer<typeof WhatsappSendReplySchema>;

export async function publishWhatsappSend(
  valkey: Pick<Redis, "publish">,
  request: WhatsappSendRequest,
  channel = whatsappSendChannel(),
): Promise<number> {
  return valkey.publish(channel, JSON.stringify(WhatsappSendRequestSchema.parse(request)));
}

export async function publishWhatsappSendReply(
  valkey: Pick<Redis, "publish">,
  reply: WhatsappSendReply,
  channel = whatsappSentChannel(),
): Promise<void> {
  await valkey.publish(channel, JSON.stringify(WhatsappSendReplySchema.parse(reply)));
}

export function subscribeWhatsappSends(
  valkey: Pick<Redis, "duplicate">,
  handler: (request: WhatsappSendRequest) => void | Promise<void>,
  channel = whatsappSendChannel(),
  onError: (err: unknown) => void = () => {},
): Promise<{ close(): Promise<void> }> {
  return subscribeJson(valkey, WhatsappSendRequestSchema, handler, channel, onError);
}

export function subscribeWhatsappSendReplies(
  valkey: Pick<Redis, "duplicate">,
  handler: (reply: WhatsappSendReply) => void | Promise<void>,
  channel = whatsappSentChannel(),
  onError: (err: unknown) => void = () => {},
): Promise<{ close(): Promise<void> }> {
  return subscribeJson(valkey, WhatsappSendReplySchema, handler, channel, onError);
}
