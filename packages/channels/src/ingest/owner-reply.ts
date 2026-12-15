import { type MessageKind, scoped } from "@botbot/db";
import type { IngestDeps } from "./deps.ts";
import { emit } from "./events.ts";
import { InboxUnavailableError } from "./ingest.ts";

export const OWNER_REPLY_REASON = "resposta_pelo_celular";

export type OwnerReplyInput = {
  workspaceId: string;
  inboxId: string;
  /** Id da mensagem no canal (o eco repetido é ignorado). */
  externalId: string;
  contact: { externalId: string; name: string | null; phone?: string | null };
  kind: MessageKind;
  text: string;
  mediaId?: string | null;
  sentAt: Date;
};

export type OwnerReplyResult = {
  duplicate: boolean;
  conversationId: string;
  messageId: string;
  /** A conversa estava no bot e passou para humano agora (há turno pendente a cancelar). */
  handedOff: boolean;
};

const isUniqueViolation = (err: unknown) =>
  typeof err === "object" &&
  err !== null &&
  ((err as { code?: unknown }).code === "23505" ||
    (err as { cause?: { code?: unknown } }).cause?.code === "23505");

/**
 * Mensagem que a equipe mandou direto do celular (WhatsApp `fromMe` com id que o Botbot não
 * gravou): entra como resposta humana já enviada, e a conversa passa para `humano` na hora (sem
 * aviso ao contato). Quem chama cancela o turno pendente quando `handedOff`; um turno em
 * andamento para com o evento `conversation.state`.
 */
export async function ingestOwnerReply(
  deps: IngestDeps,
  input: OwnerReplyInput,
): Promise<OwnerReplyResult> {
  const s = scoped(deps.db, input.workspaceId);
  const inbox = await s.inboxes.get(input.inboxId);
  if (inbox?.status !== "ativa") {
    throw new InboxUnavailableError("caixa não encontrada ou encerrada");
  }

  const known = await s.messages.findByExternalId(inbox.id, input.externalId);
  if (known) {
    return {
      duplicate: true,
      conversationId: known.conversationId,
      messageId: known.id,
      handedOff: false,
    };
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
        state: "humano",
        handoffReason: OWNER_REPLY_REASON,
        lastMessageFrom: "human",
        lastActivityAt: input.sentAt,
      });
      created = true;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      conversation = await s.conversations.openFor(contact.id);
      if (!conversation) throw err;
    }
  }

  let message: Awaited<ReturnType<typeof s.messages.insertOutbound>>;
  try {
    message = await s.messages.insertOutbound({
      conversationId: conversation.id,
      inboxId: inbox.id,
      author: "human",
      kind: input.kind,
      text: input.text,
      mediaId: input.mediaId ?? null,
      externalId: input.externalId,
      sendStatus: "enviada",
    });
  } catch (err) {
    // Corrida com o mesmo eco: o outro gravou primeiro.
    if (!isUniqueViolation(err)) throw err;
    const other = await s.messages.findByExternalId(inbox.id, input.externalId);
    if (!other) throw err;
    return {
      duplicate: true,
      conversationId: other.conversationId,
      messageId: other.id,
      handedOff: false,
    };
  }
  conversation =
    (await s.conversations.touch(conversation.id, "human", input.sentAt)) ?? conversation;

  let handedOff = false;
  if (conversation.state === "bot") {
    const updated = await s.conversations.setState(conversation.id, "humano", {
      handoffReason: OWNER_REPLY_REASON,
      ifState: "bot",
    });
    if (updated) {
      await s.conversations.update(updated.id, { unknownStreak: 0 });
      conversation = updated;
      handedOff = true;
    }
  }

  await emit(deps, s.workspaceId, "message.created", { conversationId: conversation.id, message });
  if (handedOff) {
    await emit(deps, s.workspaceId, "conversation.state", {
      conversationId: conversation.id,
      state: conversation.state,
    });
  }
  await emit(deps, s.workspaceId, "conversation.updated", { conversation, created });
  return { duplicate: false, conversationId: conversation.id, messageId: message.id, handedOff };
}
