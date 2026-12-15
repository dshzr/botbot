import { sameMessageText } from "@botbot/core";
import { type conversations, type Scoped, scoped } from "@botbot/db";
import { loadAttendant } from "./attendant.ts";
import type { IngestDeps } from "./deps.ts";
import { emit } from "./events.ts";
import { sendOutbound } from "./outbox.ts";

type Conversation = typeof conversations.$inferSelect;

export type ClosedBy = "bot" | "human" | "system";

/**
 * CAS para `encerrada`. O bot só encerra conversa que ainda está com ele; pessoa ou sistema
 * encerram de `bot` ou `humano`. `null` = já estava encerrada ou o estado mudou no meio.
 */
export async function claimClose(s: Scoped, conversationId: string, by: ClosedBy) {
  if (by === "bot")
    return s.conversations.setState(conversationId, "encerrada", { ifState: "bot" });
  const current = await s.conversations.get(conversationId);
  if (!current || current.state === "encerrada") return null;
  return s.conversations.setState(conversationId, "encerrada", { ifState: current.state });
}

/**
 * Depois do CAS: despedida do atendente (`safety.farewellMessage`, autor sistema), a não ser que
 * seja igual à resposta final que acabou de sair; e os eventos da conversa. O `conversation.state`
 * também cancela o turno em andamento no worker.
 */
export async function finishClose(
  deps: IngestDeps,
  s: Scoped,
  closed: Conversation,
  farewell: string | null | undefined,
  finalReply: string | null,
): Promise<void> {
  const text = farewell?.trim();
  if (text && !(finalReply && sameMessageText(finalReply, text))) {
    await sendOutbound(deps, s, closed, { author: "system", text });
  }
  await emit(deps, s.workspaceId, "conversation.state", {
    conversationId: closed.id,
    state: "encerrada",
  });
  await emit(deps, s.workspaceId, "conversation.updated", { conversation: closed });
}

/**
 * Encerra a conversa (botão "Encerrar" da API, encerramento da caixa) e, por padrão, envia a
 * despedida do atendente. Devolve a conversa encerrada, ou `null` se não havia o que encerrar.
 */
export async function closeConversation(
  deps: IngestDeps,
  workspaceId: string,
  conversationId: string,
  by: ClosedBy,
  opts: { farewell?: boolean } = {},
): Promise<Conversation | null> {
  const s = scoped(deps.db, workspaceId);
  const closed = await claimClose(s, conversationId, by);
  if (!closed) return null;
  let farewell: string | null | undefined;
  if (opts.farewell !== false) {
    const inbox = await s.inboxes.get(closed.inboxId);
    const loaded = await loadAttendant(s, inbox?.attendantId ?? closed.attendantId);
    farewell = loaded?.config.safety.farewellMessage;
  }
  await finishClose(deps, s, closed, farewell, null);
  return closed;
}
