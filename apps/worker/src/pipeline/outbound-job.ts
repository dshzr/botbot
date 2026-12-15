import {
  ChannelDeliveryFailedError,
  ChannelRateLimitedError,
  DELIVERY_FAILED,
  loadAttendant,
} from "@botbot/channels";
import { scoped } from "@botbot/db";
import { OUTBOUND_ATTEMPTS, OutboundJobSchema } from "@botbot/queue";
import { DelayedError, type Job, UnrecoverableError } from "bullmq";
import { botGate, workspaceTimezone } from "./conversation-turn.ts";
import type { PipelineDeps } from "./deps.ts";
import { emit } from "./events.ts";

export { DELIVERY_FAILED };

/** Estados em que a mensagem ainda sai (`aguardando_limite`: esperando vaga no limite por hora). */
const SENDABLE = new Set(["pendente", "aguardando_limite"]);

/**
 * Job `outbound`: entrega uma mensagem pelo canal da caixa. Resposta do bot passa de novo pelas
 * regras de envio (conversa com o bot, modo da caixa, limite por hora) antes de sair.
 * Barrada pelas regras: fica `cancelada` com o motivo (sem nova tentativa) e a execução do turno
 * guarda o motivo em `skipped_reason`. Falha do canal: o BullMQ tenta de novo; na última tentativa
 * a mensagem fica `erro`. Falha final do canal (`ChannelDeliveryFailedError`): `erro` na hora, sem
 * nova tentativa. Limite por hora cheio (`ChannelRateLimitedError`): a mensagem fica
 * `aguardando_limite` e o job volta para a fila atrasada até a vaga abrir (precisa do `token`).
 */
export async function processOutbound(
  deps: PipelineDeps,
  job: Pick<Job, "data" | "attemptsMade" | "opts" | "moveToDelayed">,
  token?: string,
): Promise<void> {
  const data = OutboundJobSchema.parse(job.data);
  const s = scoped(deps.db, data.workspaceId);
  const message = await s.messages.get(data.messageId);
  if (message?.direction !== "out" || !SENDABLE.has(message.sendStatus ?? "")) return;
  const conversation = await s.conversations.get(message.conversationId);
  const inbox = conversation ? await s.inboxes.get(conversation.inboxId) : null;
  const contact = conversation ? await s.contacts.get(conversation.contactId) : null;
  if (!conversation || !inbox || !contact) return;

  const finish = async (status: "erro" | "cancelada", reason: string) => {
    const updated = await s.messages.setSendStatus(message.id, status, { error: reason });
    await emit(deps, data.workspaceId, "message.updated", {
      conversationId: conversation.id,
      message: updated,
    });
  };

  await deps.hooks?.beforeOutboundGate?.(message.id);
  if (message.author === "bot") {
    const loaded = await loadAttendant(s, inbox.attendantId ?? conversation.attendantId);
    if (loaded) {
      const gate = await botGate(
        deps,
        s,
        conversation.id,
        loaded.config,
        await workspaceTimezone(s),
        {
          excludeMessageId: message.id,
          ...(data.withHandoff ? { allowState: "humano" as const } : {}),
          ...(data.withClose ? { allowState: "encerrada" as const } : {}),
        },
      );
      if (!gate.ok) {
        if (message.agentRunId) await s.runs.setSkippedReason(message.agentRunId, gate.reason);
        await finish("cancelada", gate.reason);
        return;
      }
    }
  }

  let externalId: string | null;
  try {
    ({ externalId } = await deps.channels.get(inbox.channel).deliver({
      inbox,
      conversation,
      contact,
      message: { id: message.id, text: message.text, mediaId: message.mediaId },
    }));
  } catch (err) {
    if (err instanceof ChannelRateLimitedError && token) {
      if (message.sendStatus !== "aguardando_limite") {
        const waiting = await s.messages.setSendStatus(message.id, "aguardando_limite");
        await emit(deps, data.workspaceId, "message.updated", {
          conversationId: conversation.id,
          message: waiting,
        });
      }
      deps.log.info({ retryAt: err.retryAt.toISOString() }, "limite de envios: mensagem esperando");
      await job.moveToDelayed(err.retryAt.getTime(), token);
      throw new DelayedError();
    }
    if (err instanceof ChannelDeliveryFailedError) {
      await finish("erro", DELIVERY_FAILED);
      deps.log.warn({ errorType: err.name }, "entrega falhou sem nova tentativa");
      throw new UnrecoverableError(err.message);
    }
    const attempts = job.opts.attempts ?? OUTBOUND_ATTEMPTS;
    if (job.attemptsMade + 1 >= attempts) await finish("erro", DELIVERY_FAILED);
    deps.log.warn(
      { errorType: err instanceof Error ? err.name : typeof err, attempt: job.attemptsMade + 1 },
      "entrega falhou",
    );
    throw err;
  }
  const updated = await s.messages.setSendStatus(message.id, "enviada", { externalId });
  await emit(deps, data.workspaceId, "message.updated", {
    conversationId: conversation.id,
    message: updated,
  });
}
