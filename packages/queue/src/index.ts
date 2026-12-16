import { type ConnectionOptions, type JobsOptions, Queue } from "bullmq";
import { z } from "zod";

export const KNOWLEDGE_QUEUE = "knowledge";
/** Tentativas por job e espera inicial (dobra a cada tentativa: 2 s, 4 s). */
export const KNOWLEDGE_ATTEMPTS = 3;
export const KNOWLEDGE_BACKOFF_MS = 2000;

const id = z.uuid();
export const KnowledgeJobSchema = z.discriminatedUnion("name", [
  z.object({
    name: z.literal("index-source"),
    data: z.object({ workspaceId: id, sourceId: id }),
  }),
  z.object({
    name: z.literal("index-entry"),
    data: z.object({ workspaceId: id, entryId: id }),
  }),
  z.object({
    name: z.literal("reindex-workspace"),
    data: z.object({ workspaceId: id, onlyPending: z.boolean().optional() }),
  }),
]);
export type KnowledgeJob = z.infer<typeof KnowledgeJobSchema>;
export type KnowledgeJobName = KnowledgeJob["name"];

/** Opções do ioredis a partir de `redis://:senha@host:porta/db` (o BullMQ exige `maxRetriesPerRequest: null`). */
export function connectionFromUrl(url: string): ConnectionOptions {
  const u = new URL(url);
  const db = u.pathname.length > 1 ? Number(u.pathname.slice(1)) : undefined;
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(db !== undefined && !Number.isNaN(db) ? { db } : {}),
    ...(u.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}

export type KnowledgeQueue = Queue<KnowledgeJob["data"], void, KnowledgeJobName>;

/** `name` só muda em testes (fila própria, para não cruzar com um worker de dev). */
export function createKnowledgeQueue(valkeyUrl: string, name = KNOWLEDGE_QUEUE): KnowledgeQueue {
  return new Queue(name, { connection: connectionFromUrl(valkeyUrl) });
}

/**
 * `jobId` determinístico por fonte/entrada/workspace: enquanto houver um job da mesma fonte
 * esperando, outro igual é ignorado pelo BullMQ. Jobs concluídos ou esgotados são removidos
 * (o resultado fica no banco), senão o mesmo id nunca mais poderia ser enfileirado.
 * Pedido ignorado enquanto o job roda não se perde: o job confere no fim se o pai ou o modelo
 * mudaram e refaz o trabalho.
 */
export function knowledgeJobId(job: KnowledgeJob): string {
  switch (job.name) {
    case "index-source":
      return `index-source-${job.data.sourceId}`;
    case "index-entry":
      return `index-entry-${job.data.entryId}`;
    case "reindex-workspace":
      return `reindex-workspace-${job.data.workspaceId}`;
  }
}

/** Espera máxima pelo `Queue.add`: com o Valkey fora do ar o BullMQ espera a conexão para sempre. */
export const ENQUEUE_TIMEOUT_MS = 5000;

export class EnqueueTimeoutError extends Error {
  override name = "EnqueueTimeoutError";
}

export async function enqueueKnowledge(
  queue: Pick<KnowledgeQueue, "add">,
  job: KnowledgeJob,
  timeoutMs = ENQUEUE_TIMEOUT_MS,
): Promise<void> {
  const parsed = KnowledgeJobSchema.parse(job);
  const opts: JobsOptions = {
    jobId: knowledgeJobId(parsed),
    attempts: KNOWLEDGE_ATTEMPTS,
    backoff: { type: "exponential", delay: KNOWLEDGE_BACKOFF_MS },
    removeOnComplete: true,
    removeOnFail: true,
  };
  const adding = queue.add(parsed.name, parsed.data as never, opts);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EnqueueTimeoutError("fila não respondeu")), timeoutMs);
  });
  try {
    await Promise.race([adding, timeout]);
  } finally {
    clearTimeout(timer);
    // O `add` pendente pode falhar depois do timeout: sem isso viraria rejeição não tratada.
    adding.catch(() => {});
  }
}

export {
  BACKUP_QUEUE,
  BACKUP_SCHEDULER_ID,
  type BackupQueue,
  type BackupSchedule,
  createBackupQueue,
  scheduleDailyBackup,
} from "./backup.ts";
export {
  type BotbotEvent,
  createValkey,
  DEFAULT_EVENTS_CHANNEL,
  EVENT_TYPES,
  type EventType,
  eventsChannel,
  publishEvent,
  subscribeEvents,
  VALKEY_PREFIX_RE,
  valkeyEnvPrefix,
} from "./events.ts";
export {
  type AutoReturnJob,
  AutoReturnJobSchema,
  CONVERSATION_TIMERS_QUEUE,
  cancelPendingInbound,
  closePipelineQueues,
  createPipelineQueues,
  enqueueInbound,
  enqueueOutbound,
  INBOUND_QUEUE,
  type InboundJob,
  InboundJobSchema,
  type InboundQueue,
  OUTBOUND_ATTEMPTS,
  OUTBOUND_BACKOFF_MS,
  OUTBOUND_QUEUE,
  type OutboundJob,
  OutboundJobSchema,
  type OutboundQueue,
  type PipelineQueues,
  scheduleAutoReturn,
  type TimersQueue,
} from "./pipeline.ts";
export {
  DEFAULT_WHATSAPP_COMMANDS_CHANNEL,
  DEFAULT_WHATSAPP_TEST_CHANNEL,
  E164,
  publishWhatsappCommand,
  publishWhatsappSend,
  publishWhatsappSendReply,
  subscribeWhatsappCommands,
  subscribeWhatsappSendReplies,
  subscribeWhatsappSends,
  WHATSAPP_MESSAGE_ID,
  WHATSAPP_SEND_FAILURES,
  type WhatsappCommand,
  WhatsappCommandSchema,
  type WhatsappSendReply,
  WhatsappSendReplySchema,
  type WhatsappSendRequest,
  WhatsappSendRequestSchema,
  whatsappCommandsChannel,
  whatsappSendChannel,
  whatsappSentChannel,
  whatsappTestChannel,
} from "./whatsapp.ts";
