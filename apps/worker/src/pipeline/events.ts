import { type BotbotEvent, type EventType, publishEvent } from "@botbot/queue";
import type { Redis } from "ioredis";
import type { Logger } from "pino";

export { publishEvent, subscribeEvents } from "@botbot/queue";

/** Turnos em andamento por conversa: o evento `conversation.state` cancela o da conversa. */
export type TurnAborts = {
  register(conversationId: string): AbortController;
  unregister(conversationId: string, controller: AbortController): void;
  abort(conversationId: string, reason: string): boolean;
};

export function createTurnAborts(): TurnAborts {
  const running = new Map<string, AbortController>();
  return {
    register(conversationId) {
      const c = new AbortController();
      running.set(conversationId, c);
      return c;
    },
    unregister(conversationId, controller) {
      if (running.get(conversationId) === controller) running.delete(conversationId);
    },
    abort(conversationId, reason) {
      const c = running.get(conversationId);
      if (!c) return false;
      c.abort(new Error(reason));
      return true;
    },
  };
}

/** Handler do worker: conversa que saiu do bot (pessoa assumiu, encerrou) cancela o turno. */
export function onConversationState(aborts: TurnAborts) {
  return (event: BotbotEvent) => {
    if (event.type !== "conversation.state") return;
    const { conversationId, state } = event.payload as {
      conversationId?: unknown;
      state?: unknown;
    };
    if (typeof conversationId !== "string" || state === "bot") return;
    aborts.abort(conversationId, "conversa_com_humano");
  };
}

/** Publica sem derrubar o fluxo: o evento é aviso de tela, o banco é a fonte da verdade. */
export async function emit(
  deps: { valkey: Pick<Redis, "publish">; eventsChannel: string; log: Logger },
  workspaceId: string,
  type: EventType,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await publishEvent(deps.valkey, { type, workspaceId, payload }, deps.eventsChannel);
  } catch (err) {
    deps.log.warn(
      { errorType: err instanceof Error ? err.name : typeof err, type },
      "evento não publicado",
    );
  }
}
