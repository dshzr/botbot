import { closeConversation, emit, type IngestDeps, sendOutbound } from "@botbot/channels";
import { type conversations, type messages, type Scoped, scoped } from "@botbot/db";
import {
  cancelPendingInbound,
  enqueueOutbound,
  type InboundQueue,
  scheduleAutoReturn,
  type TimersQueue,
} from "@botbot/queue";

type Conversation = typeof conversations.$inferSelect;
type Message = typeof messages.$inferSelect;

/** Filas que a API usa: entrada (agendar e cancelar turno), entrega e timers. */
export type ApiQueues = IngestDeps["queues"] & {
  inbound: Pick<InboundQueue, "add" | "getDeduplicationJobId" | "getJob">;
  timers: Pick<TimersQueue, "add">;
};

/** Dependências do atendimento na API (as da entrada de mensagens, com as filas completas). */
export type ApiPipelineDeps = Omit<IngestDeps, "queues"> & { queues: ApiQueues };

const HOUR_MS = 3600_000;

export type ActionError =
  | "not_found"
  | "conversa_encerrada"
  | "caixa_em_modo_humano"
  | "caixa_sem_atendente"
  | "mensagem_sem_erro";

export type ActionResult<T> = { ok: true; value: T } | { ok: false; error: ActionError };

const fail = <T>(error: ActionError): ActionResult<T> => ({ ok: false, error });
const ok = <T>(value: T): ActionResult<T> => ({ ok: true, value });

/** Tipo da mensagem pelo tipo do arquivo. */
export function kindOfMedia(mediaType: string): "image" | "audio" | "document" {
  if (mediaType.startsWith("image/")) return "image";
  if (mediaType.startsWith("audio/")) return "audio";
  return "document";
}

/**
 * Ações da equipe sobre as conversas (ruling R-AB). Toda mudança de estado é CAS no banco e
 * publica `conversation.state` (o worker cancela o turno em andamento) e `conversation.updated`.
 */
export function conversationService(deps: ApiPipelineDeps, workspaceId: string) {
  const s: Scoped = scoped(deps.db, workspaceId);

  async function announce(conversation: Conversation) {
    await emit(deps, workspaceId, "conversation.state", {
      conversationId: conversation.id,
      state: conversation.state,
    });
    await emit(deps, workspaceId, "conversation.updated", { conversation });
  }

  /**
   * `bot` → `humano` (CAS). Tira o turno que ainda não começou da fila; o que já roda para pelo
   * evento e relê o estado antes de gravar. Sem mensagem de passagem: quem assumiu fala.
   * Agenda a volta automática da caixa, se houver.
   */
  async function takeOver(conversation: Conversation, reason: string) {
    const updated = await s.conversations.setState(conversation.id, "humano", {
      handoffReason: reason,
      ifState: "bot",
    });
    if (!updated) return null;
    await s.conversations.update(conversation.id, { unknownStreak: 0 });
    await cancelPendingInbound(deps.queues.inbound, conversation.id);
    await announce(updated);
    const inbox = await s.inboxes.get(updated.inboxId);
    if (inbox?.autoReturnHours) {
      try {
        await scheduleAutoReturn(
          deps.queues.timers,
          { workspaceId, conversationId: updated.id, since: deps.now().toISOString() },
          inbox.autoReturnHours * HOUR_MS,
        );
      } catch (err) {
        deps.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "volta automática não agendada",
        );
      }
    }
    return updated;
  }

  /** Garante a conversa com a equipe: já `humano` fica; `bot` passa; encerrada → erro. */
  async function ensureHuman(id: string, reason: string): Promise<ActionResult<Conversation>> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await s.conversations.get(id);
      if (!current) return fail("not_found");
      if (current.state === "encerrada") return fail("conversa_encerrada");
      if (current.state === "humano") return ok(current);
      const updated = await takeOver(current, reason);
      if (updated) return ok(updated);
      // O estado mudou no meio (worker passou ou encerrou): relê.
    }
    return fail("conversa_encerrada");
  }

  return {
    assume: (id: string) => ensureHuman(id, "assumida_pela_equipe"),

    async returnToBot(id: string): Promise<ActionResult<Conversation>> {
      const current = await s.conversations.get(id);
      if (!current) return fail("not_found");
      if (current.state === "encerrada") return fail("conversa_encerrada");
      const inbox = await s.inboxes.get(current.inboxId);
      if (!inbox) return fail("not_found");
      if (inbox.mode === "humano") return fail("caixa_em_modo_humano");
      if (!inbox.attendantId) return fail("caixa_sem_atendente");
      if (current.state === "bot") return ok(current);
      const updated = await s.conversations.setState(id, "bot", {
        handoffReason: null,
        ifState: "humano",
      });
      if (!updated) {
        const again = await s.conversations.get(id);
        if (!again) return fail("not_found");
        return again.state === "bot" ? ok(again) : fail("conversa_encerrada");
      }
      await s.conversations.update(id, { unknownStreak: 0 });
      await announce(updated);
      return ok(updated);
    },

    async close(id: string): Promise<ActionResult<Conversation>> {
      const current = await s.conversations.get(id);
      if (!current) return fail("not_found");
      if (current.state === "encerrada") return fail("conversa_encerrada");
      const closed = await closeConversation(deps, workspaceId, id, "human");
      if (!closed) return fail("conversa_encerrada");
      await cancelPendingInbound(deps.queues.inbound, id);
      return ok(closed);
    },

    /** Resposta da equipe: conversa com o bot passa para `humano`; a mensagem sai pela fila. */
    async reply(
      id: string,
      input: { text: string; mediaId: string | null },
    ): Promise<ActionResult<Message>> {
      const current = await s.conversations.get(id);
      if (!current) return fail("not_found");
      let kind: "text" | "image" | "audio" | "document" = "text";
      if (input.mediaId) {
        const media = await s.media.get(input.mediaId);
        if (!media) return fail("not_found");
        kind = kindOfMedia(media.mediaType);
      }
      const human = await ensureHuman(id, "resposta_da_equipe");
      if (!human.ok) return human;
      const message = await sendOutbound(deps, s, human.value, {
        author: "human",
        text: input.text,
        ...(input.mediaId ? { mediaId: input.mediaId, kind } : {}),
      });
      return ok(message);
    },

    /** Só mensagem de saída com `erro` volta para `pendente` e para a fila. */
    async retry(conversationId: string, messageId: string): Promise<ActionResult<Message>> {
      const message = await s.messages.get(messageId);
      if (!message || message.conversationId !== conversationId) return fail("not_found");
      if (message.direction !== "out" || message.sendStatus !== "erro") {
        return fail("mensagem_sem_erro");
      }
      const updated = await s.messages.setSendStatus(messageId, "pendente", { ifStatus: "erro" });
      if (!updated) return fail("mensagem_sem_erro");
      await enqueueOutbound(
        deps.queues.outbound,
        { workspaceId, messageId },
        deps.timing?.outboundBackoffMs !== undefined
          ? { backoffMs: deps.timing.outboundBackoffMs }
          : {},
      );
      await emit(deps, workspaceId, "message.updated", { conversationId, message: updated });
      return ok(updated);
    },

    /**
     * Encerra a caixa: status `encerrada` e as conversas abertas encerradas pelo sistema, sem
     * despedida. As rotas públicas param na hora (`getByPublicKey` só acha caixa ativa).
     */
    async closeInbox(inboxId: string) {
      const inbox = await s.inboxes.get(inboxId);
      if (!inbox) return null;
      const updated =
        inbox.status === "encerrada"
          ? inbox
          : await s.inboxes.update(inboxId, { status: "encerrada" });
      if (!updated) return null;
      let closedConversations = 0;
      for (const conversationId of await s.conversations.openIdsFor(inboxId)) {
        const closed = await closeConversation(deps, workspaceId, conversationId, "system", {
          farewell: false,
        });
        if (closed) closedConversations++;
        await cancelPendingInbound(deps.queues.inbound, conversationId);
      }
      if (updated !== inbox) await emit(deps, workspaceId, "inbox.updated", { inbox: updated });
      return { inbox: updated, closedConversations };
    },
  };
}
