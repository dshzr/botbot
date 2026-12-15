export type SummaryMessage = {
  author: "contact" | "bot" | "human" | "system";
  text: string;
};

export const SUMMARY_MAX_MESSAGES = 6;
export const SUMMARY_MAX_CHARS = 800;

const LABELS: Record<SummaryMessage["author"], string> = {
  contact: "Contato",
  bot: "Atendente",
  human: "Atendente",
  system: "Sistema",
};

/**
 * Resumo curto da conversa anterior para o contexto do bot, sem chamar o modelo: as últimas 6
 * mensagens com texto (em ordem cronológica), uma linha por mensagem, até 800 caracteres. Se passar,
 * as mais antigas saem primeiro; a linha cortada termina com "…". Sem mensagens → `null`.
 */
export function previousConversationSummary(messages: SummaryMessage[]): string | null {
  const lines = messages
    .map((m) => ({ author: m.author, text: m.text.replace(/\s+/g, " ").trim() }))
    .filter((m) => m.text !== "")
    .slice(-SUMMARY_MAX_MESSAGES)
    .map((m) => `${LABELS[m.author] ?? "Sistema"}: ${m.text}`);
  if (lines.length === 0) return null;

  const kept: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const chars = Array.from(lines[i] ?? "");
    const sep = kept.length > 0 ? 1 : 0;
    if (used + sep + chars.length <= SUMMARY_MAX_CHARS) {
      kept.unshift(chars.join(""));
      used += sep + chars.length;
      continue;
    }
    const room = SUMMARY_MAX_CHARS - used - sep;
    // Só vale cortar se sobra algo além do rótulo.
    if (room > `${LABELS.contact}: `.length + 1)
      kept.unshift(`${chars.slice(0, room - 1).join("")}…`);
    break;
  }
  return kept.length > 0 ? kept.join("\n") : null;
}
