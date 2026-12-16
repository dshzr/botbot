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

// Quem o contato pede: uma pessoa da equipe (já sem acento, ver `fold`). "alguém" só depois de
// "falar com": "preciso de alguém pra entregar" não é pedido de atendimento.
const STAFF = "(?:pessoa|humano|humana|atendente|funcionari[oa]|vendedor[a]?|operador[a]?)";
const PERSON = "(?:pessoa|humano|humana|atendente|funcionari[oa]|vendedor[a]?|operador[a]?|alguem)";
const ART = "(?:(?:um|uma|o|a|ao|algum|alguma)\\s+)?";
/**
 * Frases de pedido explícito por uma pessoa (gatilho `onExplicitRequest`), sobre o texto já sem
 * acento e em minúsculas. Exigem um verbo de pedido ou a mensagem inteira ser só o pedido, para
 * "o atendente foi ótimo" não passar a conversa.
 */
const EXPLICIT_REQUEST_PATTERNS: RegExp[] = [
  // "quero falar com uma pessoa", "posso falar com um atendente?", "falar com humano"
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:falar|conversar|tratar)\\s+com\\s+${ART}${PERSON}(?![\\p{L}\\p{N}])`,
    "u",
  ),
  // "quero um atendente", "preciso de uma pessoa", "me passa pra um humano", "chama um atendente"
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:quero|queria|preciso|gostaria|chama|chame|chamar|passa|passe|transfere|transfira|me\\s+passa|me\\s+transfere)\\s+(?:(?:de|pra|para|pro|com)\\s+)?${ART}${STAFF}(?![\\p{L}\\p{N}])`,
    "u",
  ),
  // "atendente humano", "atendimento humano", "pessoa de verdade", "pessoa real"
  /(?<![\p{L}\p{N}])(?:atendente|atendimento)\s+humano(?![\p{L}\p{N}])/u,
  /(?<![\p{L}\p{N}])pessoa\s+(?:de\s+verdade|real)(?![\p{L}\p{N}])/u,
];
/** Mensagem que é só o pedido: "atendente", "Humano!", "uma pessoa, por favor". */
const ONLY_REQUEST = new RegExp(
  `^\\s*${ART}${STAFF}\\s*(?:,?\\s*(?:por\\s+favor|pfv|pf))?\\s*[.!?]*\\s*$`,
  "u",
);

/**
 * O contato pediu explicitamente uma pessoa? ("quero falar com uma pessoa", "atendente",
 * "atendimento humano"…). Sem diferenciar maiúscula nem acento; vale para o gatilho
 * `safety.handoff.onExplicitRequest`, que passa a conversa sem chamar o modelo.
 */
export function explicitHandoffRequest(text: string): boolean {
  const t = fold(text);
  return ONLY_REQUEST.test(t) || EXPLICIT_REQUEST_PATTERNS.some((re) => re.test(t));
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
