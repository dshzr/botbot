import { type JobsOptions, Queue } from "bullmq";
import { z } from "zod";
import { connectionFromUrl, ENQUEUE_TIMEOUT_MS, EnqueueTimeoutError } from "./index.ts";

export const INBOUND_QUEUE = "inbound";
export const OUTBOUND_QUEUE = "outbound";
export const CONVERSATION_TIMERS_QUEUE = "conversation-timers";

/** Entrega: 3 tentativas, espera fixa entre elas (o job marca `erro` na última). */
export const OUTBOUND_ATTEMPTS = 3;
export const OUTBOUND_BACKOFF_MS = 2000;

const id = z.uuid();
/** Os jobs levam o `workspaceId`: toda consulta do worker passa por `scoped(db, workspaceId)`. */
export const InboundJobSchema = z.object({ workspaceId: id, conversationId: id });
export type InboundJob = z.infer<typeof InboundJobSchema>;
/**
 * Marcas da resposta de um turno que mudou o estado da conversa (o próprio bot passou para humano
 * ou encerrou). Cada uma libera só o estado daquele turno na verificação da hora de enviar; modo
 * da caixa e limite por hora valem igual.
 * - `withHandoff`: libera `humano`.
 * - `withClose`: libera `encerrada` (nunca `humano`).
 */
export const OutboundJobSchema = z.object({
  workspaceId: id,
  messageId: id,
  withHandoff: z.boolean().optional(),
  withClose: z.boolean().optional(),
});
export type OutboundJob = z.infer<typeof OutboundJobSchema>;
/** `since`: desde quando a conversa está sem resposta humana (ISO). */
export const AutoReturnJobSchema = z.object({
  workspaceId: id,
  conversationId: id,
  since: z.iso.datetime({ offset: true }),
});
export type AutoReturnJob = z.infer<typeof AutoReturnJobSchema>;

export type InboundQueue = Queue<InboundJob, void, "turn">;
export type OutboundQueue = Queue<OutboundJob, void, "deliver">;
export type TimersQueue = Queue<AutoReturnJob, void, "auto-return">;

export type PipelineQueues = {
  inbound: InboundQueue;
  outbound: OutboundQueue;
  timers: TimersQueue;
};

/**
 * Filas do atendimento. `prefix` só muda em testes (chaves próprias no Valkey, sem cruzar com o
 * worker de desenvolvimento); o padrão é o do BullMQ (`bull`), o mesmo da fila `knowledge`.
 */
export function createPipelineQueues(valkeyUrl: string, prefix?: string): PipelineQueues {
  const opts = { connection: connectionFromUrl(valkeyUrl), ...(prefix ? { prefix } : {}) };
  return {
    inbound: new Queue(INBOUND_QUEUE, opts),
    outbound: new Queue(OUTBOUND_QUEUE, opts),
    timers: new Queue(CONVERSATION_TIMERS_QUEUE, opts),
  };
}

export async function closePipelineQueues(q: PipelineQueues): Promise<void> {
  await Promise.all([q.inbound.close(), q.outbound.close(), q.timers.close()]);
}

async function withTimeout(adding: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EnqueueTimeoutError("fila não respondeu")), timeoutMs);
  });
  try {
    await Promise.race([adding, timeout]);
  } finally {
    clearTimeout(timer);
    adding.catch(() => {});
  }
}

/**
 * Agenda o turno da conversa para daqui a `delayMs` (janela de agrupamento). Um job por conversa
 * (deduplicação pelo id da conversa): mensagem nova com o job ainda atrasado o substitui com a
 * espera renovada (debounce); com o job rodando, guarda um só próximo job, criado quando o atual
 * termina (nunca dois turnos da mesma conversa ao mesmo tempo); job já liberado (esperando um
 * worker) absorve a mensagem, porque o turno lê as mensagens do banco.
 */
export async function enqueueInbound(
  queue: Pick<InboundQueue, "add">,
  job: InboundJob,
  delayMs: number,
  timeoutMs = ENQUEUE_TIMEOUT_MS,
): Promise<void> {
  const data = InboundJobSchema.parse(job);
  const opts: JobsOptions = {
    delay: Math.max(0, delayMs),
    deduplication: { id: `inbound-${data.conversationId}`, replace: true, keepLastIfActive: true },
    removeOnComplete: true,
    removeOnFail: true,
  };
  await withTimeout(queue.add("turn", data, opts), timeoutMs);
}

export async function enqueueOutbound(
  queue: Pick<OutboundQueue, "add">,
  job: OutboundJob,
  opts: { backoffMs?: number; timeoutMs?: number } = {},
): Promise<void> {
  const data = OutboundJobSchema.parse(job);
  const jobOpts: JobsOptions = {
    jobId: `outbound-${data.messageId}`,
    attempts: OUTBOUND_ATTEMPTS,
    backoff: { type: "fixed", delay: opts.backoffMs ?? OUTBOUND_BACKOFF_MS },
    removeOnComplete: true,
    removeOnFail: true,
  };
  await withTimeout(queue.add("deliver", data, jobOpts), opts.timeoutMs ?? ENQUEUE_TIMEOUT_MS);
}

/** Volta automática ao bot: um timer por conversa; agendar de novo troca o anterior. */
export async function scheduleAutoReturn(
  queue: Pick<TimersQueue, "add">,
  job: AutoReturnJob,
  delayMs: number,
  timeoutMs = ENQUEUE_TIMEOUT_MS,
): Promise<void> {
  const data = AutoReturnJobSchema.parse(job);
  const opts: JobsOptions = {
    delay: Math.max(0, delayMs),
    deduplication: { id: `auto-return-${data.conversationId}`, replace: true },
    removeOnComplete: true,
    removeOnFail: true,
  };
  await withTimeout(queue.add("auto-return", data, opts), timeoutMs);
}

/**
 * Cancela o turno da conversa que ainda não começou (pessoa assumiu ou respondeu): remove o job
 * atrasado ou esperando um worker. Job ativo fica: quem para esse é o evento `conversation.state`
 * (o turno relê o estado antes de gravar). Devolve `true` se removeu.
 */
export async function cancelPendingInbound(
  queue: Pick<InboundQueue, "getDeduplicationJobId" | "getJob">,
  conversationId: string,
): Promise<boolean> {
  try {
    const jobId = await queue.getDeduplicationJobId(`inbound-${conversationId}`);
    if (!jobId) return false;
    const job = await queue.getJob(jobId);
    if (!job) return false;
    const state = await job.getState();
    if (state !== "delayed" && state !== "waiting" && state !== "prioritized") return false;
    await job.remove();
    return true;
  } catch {
    // Corrida com o worker (o job acabou de ficar ativo ou terminou): o turno relê o estado.
    return false;
  }
}
