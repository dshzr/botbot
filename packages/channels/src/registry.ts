import type { InboxChannel } from "@botbot/db";
import type { Channel } from "./types.ts";

export class ChannelNotRegisteredError extends Error {
  override name = "ChannelNotRegisteredError";
}

export type ChannelRegistry = {
  register(channel: Channel): void;
  get(kind: InboxChannel): Channel;
};

/** Registro de canais por tipo; registrar de novo o mesmo tipo troca o anterior. */
export function createChannelRegistry(channels: Channel[] = []): ChannelRegistry {
  const byKind = new Map<InboxChannel, Channel>();
  const registry: ChannelRegistry = {
    register(channel) {
      byKind.set(channel.kind, channel);
    },
    get(kind) {
      const channel = byKind.get(kind);
      if (!channel) throw new ChannelNotRegisteredError(`canal não registrado: ${kind}`);
      return channel;
    },
  };
  for (const c of channels) registry.register(c);
  return registry;
}

const defaultRegistry = createChannelRegistry();

/** Registro do processo (o worker registra os canais na subida). */
export function registerChannel(channel: Channel): void {
  defaultRegistry.register(channel);
}

export function getChannel(kind: InboxChannel): Channel {
  return defaultRegistry.get(kind);
}

export function defaultChannelRegistry(): ChannelRegistry {
  return defaultRegistry;
}

/**
 * Widget e página pública: o visitante recebe a mensagem pelo WebSocket público (Task 4), a
 * partir do evento `message.updated` que o job `outbound` publica ao marcar `enviada`. Aqui não
 * há nada a chamar; não há id externo.
 */
export function webChannel(kind: "widget" | "pagina_publica"): Channel {
  return { kind, deliver: async () => ({ externalId: null }) };
}
