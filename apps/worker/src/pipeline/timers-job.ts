import { scoped } from "@botbot/db";
import {
  type AutoReturnJob,
  AutoReturnJobSchema,
  enqueueInbound,
  scheduleAutoReturn,
} from "@botbot/queue";
import type { PipelineDeps } from "./deps.ts";
import { emit } from "./events.ts";

const HOUR_MS = 3600_000;

/**
 * Volta automática ao bot: conversa com humano e sem resposta de pessoa há `auto_return_hours`
 * volta ao bot. Resposta humana depois do agendamento empurra o prazo (reagenda o que falta).
 */
export async function processAutoReturn(
  deps: Pick<PipelineDeps, "db" | "queues" | "valkey" | "eventsChannel" | "log" | "now" | "timing">,
  job: AutoReturnJob,
): Promise<"returned" | "rescheduled" | "ignored"> {
  const data = AutoReturnJobSchema.parse(job);
  const s = scoped(deps.db, data.workspaceId);
  const conversation = await s.conversations.get(data.conversationId);
  if (conversation?.state !== "humano") return "ignored";
  const inbox = await s.inboxes.get(conversation.inboxId);
  if (!inbox?.autoReturnHours) return "ignored";

  const recent = await s.messages.listFor(conversation.id, { limit: 200 });
  const lastHuman =
    recent
      .filter((m) => m.author === "human")
      .at(-1)
      ?.createdAt.getTime() ?? 0;
  const since = Math.max(lastHuman, new Date(data.since).getTime());
  const due = since + inbox.autoReturnHours * HOUR_MS;
  const now = deps.now().getTime();
  if (now < due) {
    await scheduleAutoReturn(deps.queues.timers, data, due - now);
    return "rescheduled";
  }
  const updated = await s.conversations.setState(conversation.id, "bot", {
    handoffReason: null,
    ifState: "humano",
  });
  if (!updated) return "ignored";
  await emit(deps, data.workspaceId, "conversation.state", {
    conversationId: updated.id,
    state: "bot",
  });
  await emit(deps, data.workspaceId, "conversation.updated", { conversation: updated });
  if (updated.lastMessageFrom === "contact") {
    await enqueueInbound(
      deps.queues.inbound,
      { workspaceId: data.workspaceId, conversationId: updated.id },
      0,
    );
  }
  return "returned";
}
