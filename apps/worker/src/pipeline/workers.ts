import {
  type AutoReturnJob,
  CONVERSATION_TIMERS_QUEUE,
  connectionFromUrl,
  INBOUND_QUEUE,
  type InboundJob,
  OUTBOUND_QUEUE,
  type OutboundJob,
  subscribeEvents,
} from "@botbot/queue";
import { Worker } from "bullmq";
import type { PipelineDeps } from "./deps.ts";
import { onConversationState } from "./events.ts";
import { processInbound } from "./inbound-job.ts";
import { processOutbound } from "./outbound-job.ts";
import { processAutoReturn } from "./timers-job.ts";

export type PipelineWorkers = { close(): Promise<void> };

/** Turnos de conversas diferentes em paralelo (padrão); a trava garante um por conversa. */
export const INBOUND_CONCURRENCY = 4;

/**
 * Entregas em paralelo (padrão; `OUTBOUND_CONCURRENCY` no ambiente troca). A ordem não depende
 * disto: a trava de envio da caixa e a espera pelas mensagens mais antigas da conversa garantem.
 */
export const OUTBOUND_CONCURRENCY = 10;

/**
 * Sobe os workers do atendimento: `inbound` (turnos), `outbound` (entregas; caixas diferentes em
 * paralelo, uma por vez em cada caixa) e `conversation-timers` (volta automática), mais a assinatura dos eventos que
 * cancelam o turno quando uma pessoa assume a conversa.
 */
export async function startPipelineWorkers(
  deps: PipelineDeps,
  valkeyUrl: string,
  opts: {
    prefix?: string;
    /** `OUTBOUND_CONCURRENCY`: envios ao mesmo tempo. */
    outboundConcurrency?: number;
    /** `WORKER_TURN_CONCURRENCY`: turnos ao mesmo tempo (padrão 4). */
    turnConcurrency?: number;
  } = {},
): Promise<PipelineWorkers> {
  const base = {
    connection: connectionFromUrl(valkeyUrl),
    ...(opts.prefix ? { prefix: opts.prefix } : {}),
  };
  const logError = (queue: string) => (err: Error) =>
    deps.log.error({ errorType: err.name, queue }, "erro no worker do atendimento");

  const inbound = new Worker<InboundJob>(
    INBOUND_QUEUE,
    (job, token) => processInbound(deps, job, token),
    { ...base, concurrency: opts.turnConcurrency ?? INBOUND_CONCURRENCY },
  );
  const outbound = new Worker<OutboundJob>(
    OUTBOUND_QUEUE,
    (job, token) => processOutbound(deps, job, token),
    { ...base, concurrency: opts.outboundConcurrency ?? OUTBOUND_CONCURRENCY },
  );
  const timers = new Worker<AutoReturnJob>(
    CONVERSATION_TIMERS_QUEUE,
    async (job) => {
      await processAutoReturn(deps, job.data);
    },
    base,
  );
  inbound.on("error", logError(INBOUND_QUEUE));
  outbound.on("error", logError(OUTBOUND_QUEUE));
  timers.on("error", logError(CONVERSATION_TIMERS_QUEUE));

  const subscription = await subscribeEvents(
    deps.valkey,
    onConversationState(deps.aborts),
    deps.eventsChannel,
    (err) =>
      deps.log.warn({ errorType: err instanceof Error ? err.name : typeof err }, "evento inválido"),
  );
  await Promise.all([inbound.waitUntilReady(), outbound.waitUntilReady(), timers.waitUntilReady()]);

  return {
    async close() {
      await subscription.close();
      await Promise.all([inbound.close(), outbound.close(), timers.close()]);
    },
  };
}
