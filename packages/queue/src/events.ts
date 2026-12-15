import { Redis, type RedisOptions } from "ioredis";
import { connectionFromUrl } from "./index.ts";

export const EVENT_TYPES = [
  "message.created",
  "message.updated",
  "conversation.updated",
  "conversation.handoff",
  "inbox.updated",
  /** Quem muda o estado da conversa fora do worker (pessoa assumiu) avisa o worker. */
  "conversation.state",
  /** Serviço `whatsapp`: QR novo para ler (`{ inboxId, qr }`). */
  "whatsapp.qr",
  /** Serviço `whatsapp`: código de pareamento de 8 dígitos (`{ inboxId, code }`). */
  "whatsapp.pairing_code",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export type BotbotEvent = {
  type: EventType;
  workspaceId: string;
  payload: Record<string, unknown>;
};

/** Canal pub/sub dos eventos; o prefixo só muda em testes. */
export const DEFAULT_EVENTS_CHANNEL = "botbot:events";
export const eventsChannel = (prefix?: string) =>
  prefix ? `${prefix}:events` : DEFAULT_EVENTS_CHANNEL;

type Publisher = Pick<Redis, "publish">;

/** Cliente do Valkey para comandos (trava, eventos); o BullMQ usa conexões próprias. */
export function createValkey(url: string): Redis {
  return new Redis(connectionFromUrl(url) as RedisOptions);
}

export async function publishEvent(
  valkey: Publisher,
  event: BotbotEvent,
  channel = DEFAULT_EVENTS_CHANNEL,
): Promise<void> {
  await valkey.publish(channel, JSON.stringify(event));
}

function parseEvent(raw: string): BotbotEvent | null {
  try {
    const v = JSON.parse(raw) as Partial<BotbotEvent>;
    if (
      typeof v?.type === "string" &&
      (EVENT_TYPES as readonly string[]).includes(v.type) &&
      typeof v.workspaceId === "string" &&
      v.payload !== null &&
      typeof v.payload === "object"
    ) {
      return v as BotbotEvent;
    }
  } catch {
    // mensagem malformada: ignorada
  }
  return null;
}

/**
 * Assina os eventos numa conexão dedicada (uma conexão em modo SUBSCRIBE não aceita outros
 * comandos). Resolve depois que a assinatura está ativa. Erro do handler não derruba a assinatura.
 */
export async function subscribeEvents(
  valkey: Pick<Redis, "duplicate">,
  handler: (event: BotbotEvent) => void | Promise<void>,
  channel = DEFAULT_EVENTS_CHANNEL,
  onError: (err: unknown) => void = () => {},
): Promise<{ close(): Promise<void> }> {
  const sub = valkey.duplicate();
  sub.on("error", onError);
  sub.on("message", (ch: string, raw: string) => {
    if (ch !== channel) return;
    const event = parseEvent(raw);
    if (!event) return;
    try {
      Promise.resolve(handler(event)).catch(onError);
    } catch (err) {
      onError(err);
    }
  });
  await sub.subscribe(channel);
  return {
    close: async () => {
      sub.removeAllListeners("message");
      await sub.quit().catch(() => sub.disconnect());
    },
  };
}
