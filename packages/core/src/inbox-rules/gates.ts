export type InboxMode = "bot" | "bot_fora_do_horario" | "humano";
export type ConversationState = "bot" | "humano" | "encerrada";
export type BotSkipReason =
  | "conversa_com_humano"
  | "caixa_modo_humano"
  | "dentro_do_horario_humano"
  | "limite_por_hora"
  | "conversa_encerrada";

export type ShouldBotReplyInput = {
  mode: InboxMode;
  /** Resultado de `isWithinSchedule` na hora da checagem (só conta no `bot_fora_do_horario`). */
  withinSchedule: boolean;
  conversationState: ConversationState;
  /** Respostas do bot para este contato na última hora. */
  repliesLastHour: number;
  maxPerHour: number;
};

/**
 * O bot pode responder agora? Os motivos são checados nesta ordem: conversa encerrada, conversa com
 * humano, caixa em modo humano, dentro do horário humano (`bot_fora_do_horario`) e limite por hora.
 * No modo `bot` o horário é ignorado.
 */
export function shouldBotReply(
  input: ShouldBotReplyInput,
): { ok: true } | { ok: false; reason: BotSkipReason } {
  if (input.conversationState === "encerrada") return { ok: false, reason: "conversa_encerrada" };
  if (input.conversationState === "humano") return { ok: false, reason: "conversa_com_humano" };
  if (input.mode === "humano") return { ok: false, reason: "caixa_modo_humano" };
  if (input.mode === "bot_fora_do_horario" && input.withinSchedule) {
    return { ok: false, reason: "dentro_do_horario_humano" };
  }
  if (input.repliesLastHour >= input.maxPerHour) return { ok: false, reason: "limite_por_hora" };
  return { ok: true };
}
