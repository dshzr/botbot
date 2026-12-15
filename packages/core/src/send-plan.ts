/** Acima disso a resposta sai em partes (WhatsApp). */
export const MAX_PART_CHARS = 700;
/** "Digitando" nunca passa disso antes da variação. */
export const MAX_TYPING_MS = 8000;
const TYPING_START_MS = 1200;
const TYPING_PER_CHAR_MS = 35;
/** Variação do "digitando": ±25%. */
const TYPING_JITTER = 0.25;
const PAUSE_MIN_MS = 1000;
const PAUSE_SPAN_MS = 2000;

export type SendPlan = { parts: string[]; typingMs: number[]; pausesMs: number[] };

/** Tempo de "digitando" antes da variação: `min(8000, 1200 + 35 × caracteres)`. */
export function typingBaseMs(chars: number): number {
  return Math.min(MAX_TYPING_MS, TYPING_START_MS + TYPING_PER_CHAR_MS * chars);
}

/** "Digitando" de uma parte com `chars` caracteres, já com a variação de ±25%. */
export function typingMsFor(chars: number, rand: () => number): number {
  return Math.round(typingBaseMs(chars) * (1 - TYPING_JITTER + 2 * TYPING_JITTER * rand()));
}

/**
 * Junta os pedaços na ordem enquanto couberem em `MAX_PART_CHARS` (com o separador). Pedaço maior
 * que o limite passa por `split` (o nível de baixo) antes de entrar.
 */
function pack(pieces: string[], sep: string, split: (piece: string) => string[]): string[] {
  const out: string[] = [];
  let current = "";
  for (const raw of pieces) {
    for (const piece of raw.length > MAX_PART_CHARS ? split(raw) : [raw]) {
      if (!current) current = piece;
      else if (current.length + sep.length + piece.length <= MAX_PART_CHARS) {
        current += sep + piece;
      } else {
        out.push(current);
        current = piece;
      }
    }
  }
  if (current) out.push(current);
  return out;
}

/** Entre palavras; palavra maior que o limite (um link) fica inteira. */
const byWords = (text: string) => pack(text.split(/\s+/).filter(Boolean), " ", (word) => [word]);

/** Fim de frase (`.`, `!`, `?`, `…`) seguido de espaço. */
const bySentences = (text: string) =>
  pack(
    text
      .split(/(?<=[.!?…])\s+/)
      .map((s) => s.trim())
      .filter(Boolean),
    " ",
    byWords,
  );

/**
 * Plano do envio humanizado de uma resposta: até `MAX_PART_CHARS` sai inteira; acima disso divide
 * em pontos naturais (parágrafo, depois frase, por último entre palavras, nunca no meio de uma).
 * Cada parte tem um "digitando" proporcional ao tamanho com ±25% de variação, e entre as partes
 * uma pausa de 1 a 3 s. `rand` (0 ≤ x < 1) é chamado na ordem: digitando de cada parte, depois as
 * pausas; com `Math.random` nunca sai intervalo fixo.
 */
export function planSend(text: string, rand: () => number): SendPlan {
  const trimmed = text.trim();
  const parts = !trimmed
    ? []
    : trimmed.length <= MAX_PART_CHARS
      ? [trimmed]
      : pack(
          trimmed
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean),
          "\n\n",
          bySentences,
        );
  const typingMs = parts.map((part) => typingMsFor(part.length, rand));
  const pausesMs = parts.slice(1).map(() => Math.round(PAUSE_MIN_MS + PAUSE_SPAN_MS * rand()));
  return { parts, typingMs, pausesMs };
}
