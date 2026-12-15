import { fold } from "./text.ts";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Primeira palavra-chave que aparece no texto, como palavra inteira (fronteira de letra ou dígito
 * Unicode), sem diferenciar maiúscula nem acento. Palavra-chave com várias palavras casa como frase
 * (qualquer espaço entre elas). Devolve a palavra-chave como foi configurada; vazias são ignoradas.
 */
export function keywordHandoff(text: string, keywords: string[]): string | null {
  const haystack = fold(text);
  for (const keyword of keywords) {
    const words = fold(keyword).trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const body = words.map(escapeRegExp).join("\\s+");
    if (new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "u").test(haystack)) {
      return keyword;
    }
  }
  return null;
}

export type UnknownTurn = {
  replyText: string;
  /** Mensagem padrão de "não sei" do atendente. */
  unknownAnswerMessage: string;
  /** O turno passou a conversa para humano. */
  handoff: boolean;
};

/**
 * Próximo valor da sequência de respostas "não sei": soma 1 se o turno teve handoff ou se a resposta
 * é a mensagem de "não sei" (sem espaços nas pontas, maiúscula ou acento); senão volta a 0.
 */
export function nextUnknownStreak(prev: number, turn: UnknownTurn): number {
  const isUnknown = isUnknownReply(turn.replyText, turn.unknownAnswerMessage);
  return turn.handoff || isUnknown ? prev + 1 : 0;
}

/**
 * A resposta é a mensagem de "não sei"? Mesma comparação do `nextUnknownStreak`: sem espaços nas
 * pontas, maiúscula ou acento. Mensagem de "não sei" vazia nunca casa.
 */
export function isUnknownReply(replyText: string, unknownAnswerMessage: string): boolean {
  const expected = fold(unknownAnswerMessage).trim();
  return expected !== "" && fold(replyText).trim() === expected;
}

/** Dois textos iguais para o contato (sem espaços nas pontas, maiúscula ou acento)? */
export function sameMessageText(a: string, b: string): boolean {
  return fold(a).trim() === fold(b).trim();
}

/** A sequência atingiu o limite configurado? Limite nulo ou 0 desliga o gatilho. */
export function unknownStreakTriggers(
  streak: number,
  afterUnknownAnswers: number | null | undefined,
): boolean {
  return afterUnknownAnswers != null && afterUnknownAnswers > 0 && streak >= afterUnknownAnswers;
}
