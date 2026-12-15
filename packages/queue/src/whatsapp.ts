import type { Redis } from "ioredis";
import { z } from "zod";

/** Canal pub/sub dos comandos para o serviço `whatsapp`; o prefixo só muda em testes. */
export const DEFAULT_WHATSAPP_COMMANDS_CHANNEL = "whatsapp:commands";
export const whatsappCommandsChannel = (prefix?: string) =>
  prefix ? `${prefix}:whatsapp:commands` : DEFAULT_WHATSAPP_COMMANDS_CHANNEL;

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
 * Assina os comandos numa conexão dedicada. Comando malformado é ignorado; erro do handler vai
 * para `onError` e não derruba a assinatura. Resolve depois que a assinatura está ativa.
 */
export async function subscribeWhatsappCommands(
  valkey: Pick<Redis, "duplicate">,
  handler: (command: WhatsappCommand) => void | Promise<void>,
  channel = DEFAULT_WHATSAPP_COMMANDS_CHANNEL,
  onError: (err: unknown) => void = () => {},
): Promise<{ close(): Promise<void> }> {
  const sub = valkey.duplicate();
  sub.on("error", onError);
  sub.on("message", (ch: string, raw: string) => {
    if (ch !== channel) return;
    let parsed: WhatsappCommand;
    try {
      const result = WhatsappCommandSchema.safeParse(JSON.parse(raw));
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
