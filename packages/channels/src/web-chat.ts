import type { Channel } from "./types.ts";

/**
 * Widget e página pública. A entrega não chama nada: o job `outbound` marca a mensagem como
 * `enviada` e publica `message.updated`; o WebSocket público (hub da API) repassa ao visitante
 * dono da conversa, e o widget busca o que perdeu por `GET /api/public/chat/:key/messages?after=`.
 * Não há id externo.
 */
export function webChatChannel(kind: "widget" | "pagina_publica"): Channel {
  return { kind, deliver: async () => ({ externalId: null }) };
}
