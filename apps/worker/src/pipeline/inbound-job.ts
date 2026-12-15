import { scoped } from "@botbot/db";
import { enqueueInbound, InboundJobSchema } from "@botbot/queue";
import { DelayedError, type Job } from "bullmq";
import { conversationTurn } from "./conversation-turn.ts";
import type { PipelineDeps } from "./deps.ts";
import { acquireLock, conversationLockKey } from "./lock.ts";

/**
 * Job `inbound`: pega a trava da conversa e roda um turno. Trava ocupada → o job volta para a
 * fila atrasado (nunca é descartado). Mensagem do contato que chegou durante o turno → agenda
 * outro turno depois da janela.
 */
export async function processInbound(
  deps: PipelineDeps,
  job: Pick<Job, "data" | "moveToDelayed">,
  token?: string,
): Promise<void> {
  const data = InboundJobSchema.parse(job.data);
  const lock = await acquireLock(
    deps.valkey,
    conversationLockKey(deps.lockPrefix, data.conversationId),
    {
      ttlMs: deps.timing.lockTtlMs,
      renewMs: deps.timing.lockRenewMs,
      onError: (err) =>
        deps.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "falha ao renovar trava",
        ),
    },
  );
  if (!lock) {
    await job.moveToDelayed(Date.now() + deps.timing.lockRetryMs, token);
    throw new DelayedError();
  }
  let lastInboundId: string | null = null;
  try {
    ({ lastInboundId } = await conversationTurn(deps, data, lock.signal));
  } finally {
    await lock
      .release()
      .catch((err: unknown) =>
        deps.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "falha ao soltar trava",
        ),
      );
  }
  if (!lastInboundId) return;
  const s = scoped(deps.db, data.workspaceId);
  if (!(await s.messages.hasInboundAfter(data.conversationId, lastInboundId))) return;
  const conversation = await s.conversations.get(data.conversationId);
  if (conversation?.state !== "bot") return;
  const inbox = await s.inboxes.get(conversation.inboxId);
  await enqueueInbound(
    deps.queues.inbound,
    data,
    deps.timing.groupingWindowMs ?? inbox?.groupingWindowMs ?? 4000,
  );
}
