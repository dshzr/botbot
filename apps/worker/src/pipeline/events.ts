import type { BotbotEvent } from "@botbot/queue";

export { emit } from "@botbot/channels";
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
