import { isWithinSchedule } from "@botbot/core";
import type { conversations, InboxSchedule, inboxes, Scoped } from "@botbot/db";
import { enqueueOutbound } from "@botbot/queue";
import type { IngestDeps } from "./deps.ts";
import { emit } from "./events.ts";

type Conversation = typeof conversations.$inferSelect;
type Inbox = typeof inboxes.$inferSelect;

/** Intervalo mínimo entre dois avisos de fora do horário na mesma conversa (R-G). */
export const OUT_OF_HOURS_GAP_MS = 12 * 3600_000;

/**
 * Grava a mensagem de saída `pendente`, avisa a tela e enfileira a entrega. Toda saída (resposta,
 * boas-vindas, passagem, avisos) passa por aqui e pelo job `outbound` (R-H). Mensagem do sistema
 * não muda `last_message_from`: a conversa continua "para responder" depois da passagem.
 */
export async function sendOutbound(
  deps: IngestDeps,
  s: Scoped,
  conversation: Pick<Conversation, "id" | "inboxId">,
  input: {
    author: "bot" | "human" | "system";
    text: string;
    agentRunId?: string | null;
    /** Anexo (resposta da equipe com mídia); o tipo vem junto. */
    mediaId?: string | null;
    kind?: "text" | "image" | "audio" | "document";
    withHandoff?: boolean;
    withClose?: boolean;
  },
) {
  const message = await s.messages.insertOutbound({
    conversationId: conversation.id,
    inboxId: conversation.inboxId,
    author: input.author,
    text: input.text,
    agentRunId: input.agentRunId ?? null,
    ...(input.mediaId ? { mediaId: input.mediaId, kind: input.kind ?? "document" } : {}),
  });
  if (input.author !== "system") {
    await s.conversations.touch(conversation.id, input.author, deps.now());
  }
  await emit(deps, s.workspaceId, "message.created", { conversationId: conversation.id, message });
  await enqueueOutbound(
    deps.queues.outbound,
    {
      workspaceId: s.workspaceId,
      messageId: message.id,
      ...(input.withHandoff ? { withHandoff: true } : {}),
      ...(input.withClose ? { withClose: true } : {}),
    },
    deps.timing?.outboundBackoffMs !== undefined
      ? { backoffMs: deps.timing.outboundBackoffMs }
      : {},
  );
  return message;
}

export function hasSchedule(schedule: InboxSchedule): boolean {
  return Object.values(schedule.days ?? {}).some((ranges) => (ranges?.length ?? 0) > 0);
}

/**
 * R-G: aviso de fora do horário quando quem atende é gente (caixa `humano` ou conversa com
 * humano), a caixa tem horário e agora está fora dele, a mensagem existe e o último aviso foi há
 * mais de 12 h (reserva atômica no banco). Nos modos com bot quem responde é o bot.
 */
export async function maybeSendOutOfHours(
  deps: IngestDeps,
  s: Scoped,
  inbox: Inbox,
  conversation: Conversation,
): Promise<boolean> {
  if (inbox.mode !== "humano" && conversation.state !== "humano") return false;
  const text = inbox.outOfHoursMessage?.trim();
  if (!text || !hasSchedule(inbox.schedule)) return false;
  const now = deps.now();
  const timezone = (await s.workspace.get())?.timezone ?? "America/Sao_Paulo";
  if (isWithinSchedule(inbox.schedule, timezone, now)) return false;
  if (!(await s.conversations.claimOutOfHours(conversation.id, now, OUT_OF_HOURS_GAP_MS))) {
    return false;
  }
  await sendOutbound(deps, s, conversation, { author: "system", text });
  return true;
}
