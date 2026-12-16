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

/** Letras, números, `_`, `.`, `-` e `:` no meio; sem espaço nem curinga do PSUBSCRIBE. */
export const VALKEY_PREFIX_RE = /^[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*$/;

/**
 * Prefixo de ambiente dos canais pub/sub (e das chaves do WhatsApp). O pub/sub do Valkey é
 * global, não respeita o número do banco: sem prefixo, duas pilhas no mesmo servidor (dev, E2E,
 * pilha do QR) recebem os eventos uma da outra. Padrão: `db<N>` a partir do banco da
 * `VALKEY_URL` (`redis://host:6390/12` → `db12`, sem banco → `db0`); `override` vem de
 * `VALKEY_CHANNEL_PREFIX`. Os canais ficam `db12:events`, `db12:whatsapp:commands` etc.
 */
export function valkeyEnvPrefix(valkeyUrl: string, override?: string): string {
  const custom = override?.trim().replace(/:+$/, "");
  if (custom) {
    if (!VALKEY_PREFIX_RE.test(custom)) throw new Error("VALKEY_CHANNEL_PREFIX inválido");
    return custom;
  }
  const path = new URL(valkeyUrl).pathname.slice(1);
  const db = path === "" ? 0 : Number(path);
  if (!Number.isInteger(db) || db < 0) throw new Error("VALKEY_URL com número de banco inválido");
  return `db${db}`;
}

/** Canal pub/sub dos eventos; os serviços sempre passam o prefixo de ambiente. */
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
