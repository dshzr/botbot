import { type MessageKind, scoped } from "@botbot/db";
import { enqueueInbound } from "@botbot/queue";
import type { IngestDeps } from "./deps.ts";
import { emit } from "./events.ts";
import { maybeSendOutOfHours } from "./outbox.ts";

export type IngestInput = {
  /** Workspace da caixa (a rota pública o tira de `getByPublicKey`/`getBySlug`). */
  workspaceId: string;
  inboxId: string;
  /** Id da mensagem no canal: o reenvio da mesma mensagem é ignorado. */
  externalId: string;
  contact: { externalId: string; name: string | null; phone?: string | null };
  kind: MessageKind;
  text: string;
  mediaId?: string | null;
  receivedAt: Date;
  /**
   * Motivo para deixar a conversa com a equipe sem turno do bot e sem aviso automático ao contato
   * (WhatsApp: mensagem atrasada, contato fora do público). A conversa nova nasce `humano`; a do
   * bot passa para `humano`. Quem chama cancela o turno pendente se `handedOff`.
   */
  handoff?: string | null;
};

/**
 * `messageId`: a mensagem gravada agora ou, no reenvio, a que já existia. `handedOff`: a conversa
 * estava no bot e passou para humano agora (há turno pendente a cancelar).
 */
export type IngestResult = {
  duplicate: boolean;
  conversationId: string;
  messageId: string;
  handedOff?: boolean;
};

export class InboxUnavailableError extends Error {
  override name = "InboxUnavailableError";
}

const isUniqueViolation = (err: unknown) =>
  typeof err === "object" &&
  err !== null &&
  ((err as { code?: unknown }).code === "23505" ||
    (err as { cause?: { code?: unknown } }).cause?.code === "23505");

/**
 * Entrada de uma mensagem do contato: grava o contato, abre ou reaproveita a conversa, grava a
 * mensagem, publica `message.created` e, com a conversa no bot, agenda o turno para o fim da janela
 * de agrupamento (cada mensagem nova empurra o turno). Com a conversa com humano, só o aviso de
 * fora do horário (R-G) pode sair daqui.
 */
export async function ingestInbound(deps: IngestDeps, input: IngestInput): Promise<IngestResult> {
  const s = scoped(deps.db, input.workspaceId);
  const inbox = await s.inboxes.get(input.inboxId);
  if (inbox?.status !== "ativa") {
    throw new InboxUnavailableError("caixa não encontrada ou encerrada");
  }

  const known = await s.messages.findByExternalId(inbox.id, input.externalId);
  if (known) {
    return { duplicate: true, conversationId: known.conversationId, messageId: known.id };
  }

  const contact = await s.contacts.upsertByExternalId(inbox.id, input.contact.externalId, {
    name: input.contact.name,
    phone: input.contact.phone ?? null,
  });

  let conversation = await s.conversations.openFor(contact.id);
  let created = false;
  if (!conversation) {
    try {
      conversation = await s.conversations.insert({
        inboxId: inbox.id,
        contactId: contact.id,
        attendantId: inbox.attendantId,
        // Caixa em modo humano (ou contato que o bot não atende): já nasce com a equipe.
        state: inbox.mode === "humano" || input.handoff ? "humano" : "bot",
        ...(input.handoff ? { handoffReason: input.handoff } : {}),
        lastMessageFrom: "contact",
        lastActivityAt: input.receivedAt,
      });
      created = true;
    } catch (err) {
      // Duas mensagens ao mesmo tempo: a outra abriu a conversa primeiro.
      if (!isUniqueViolation(err)) throw err;
      conversation = await s.conversations.openFor(contact.id);
      if (!conversation) throw err;
    }
  }

  const message = await s.messages.insertInbound({
    conversationId: conversation.id,
    inboxId: inbox.id,
    kind: input.kind,
    text: input.text,
    mediaId: input.mediaId ?? null,
    externalId: input.externalId,
  });
  if (!message) {
    // Corrida com o mesmo id externo: a outra requisição gravou primeiro.
    const other = await s.messages.findByExternalId(inbox.id, input.externalId);
    if (!other) throw new Error("mensagem duplicada não encontrada");
    return { duplicate: true, conversationId: other.conversationId, messageId: other.id };
  }
  conversation =
    (await s.conversations.touch(conversation.id, "contact", input.receivedAt)) ?? conversation;

  let handedOff = false;
  if (input.handoff && conversation.state === "bot") {
    const updated = await s.conversations.setState(conversation.id, "humano", {
      handoffReason: input.handoff,
      ifState: "bot",
    });
    if (updated) {
      await s.conversations.update(updated.id, { unknownStreak: 0 });
      conversation = updated;
      handedOff = true;
    } else {
      conversation = (await s.conversations.get(conversation.id)) ?? conversation;
    }
  }

  await emit(deps, s.workspaceId, "message.created", {
    conversationId: conversation.id,
    message,
  });
  if (handedOff) {
    // O worker para um turno em andamento ao ver este evento (mesmo caminho do "assumir").
    await emit(deps, s.workspaceId, "conversation.state", {
      conversationId: conversation.id,
      state: conversation.state,
    });
  }
  await emit(deps, s.workspaceId, "conversation.updated", { conversation, created });

  if (input.handoff) {
    // Atrasada ou fora do público: fica para a equipe, sem nenhuma mensagem automática.
  } else if (conversation.state === "bot") {
    const delay = deps.timing?.groupingWindowMs ?? inbox.groupingWindowMs;
    await enqueueInbound(
      deps.queues.inbound,
      { workspaceId: s.workspaceId, conversationId: conversation.id },
      delay,
    );
  } else {
    await maybeSendOutOfHours(deps, s, inbox, conversation);
  }
  return { duplicate: false, conversationId: conversation.id, messageId: message.id, handedOff };
}
