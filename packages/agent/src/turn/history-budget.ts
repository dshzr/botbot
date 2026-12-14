import type { ChatMessage } from "./types.ts";

/** Estimativa grosseira de tokens: `ceil(caracteres / 4)`. */
export function estimateTokens(message: ChatMessage): number {
  return estimateTextTokens(message.text);
}

export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Mantém as mensagens mais recentes que cabem no orçamento, em ordem cronológica.
 * Para na primeira (de trás para frente) que não cabe: nunca pula uma mensagem para
 * encaixar outra mais antiga, para o histórico continuar contíguo.
 */
export function trimHistory(
  history: ChatMessage[],
  budgetTokens: number,
  estimate: (m: ChatMessage) => number,
): ChatMessage[] {
  let used = 0;
  let start = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (!msg) break;
    const cost = estimate(msg);
    if (used + cost > budgetTokens) break;
    used += cost;
    start = i;
  }
  return history.slice(start);
}
