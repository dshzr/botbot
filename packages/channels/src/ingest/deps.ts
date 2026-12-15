import type { Db } from "@botbot/db";
import type { InboundQueue, OutboundQueue, publishEvent } from "@botbot/queue";

/** Só o `warn` (pino e o logger do Fastify servem). */
export type IngestLog = { warn(obj: object, msg: string): void };

/**
 * O que a entrada de mensagens precisa. Vive aqui (e não no worker) porque o worker e a API
 * (rotas públicas do widget) gravam mensagens do contato pelo mesmo caminho (ruling R-Q).
 */
export type IngestDeps = {
  db: Db;
  /** Conexão de comandos do Valkey (só `publish`). */
  valkey: Parameters<typeof publishEvent>[0];
  queues: { inbound: Pick<InboundQueue, "add">; outbound: Pick<OutboundQueue, "add"> };
  eventsChannel: string;
  log: IngestLog;
  now: () => Date;
  timing?: { groupingWindowMs?: number; outboundBackoffMs?: number };
};
