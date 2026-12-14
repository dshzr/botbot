import { type Chunk, estimateTokens, type Section } from "./types.ts";

const CHARS_PER_TOKEN = 4;

type Unit = { text: string; sep: string };

export function chunkSections(
  sections: Section[],
  opts: { targetTokens?: number; overlapTokens?: number } = {},
): Chunk[] {
  const targetChars = (opts.targetTokens ?? 800) * CHARS_PER_TOKEN;
  const overlapChars = (opts.overlapTokens ?? 100) * CHARS_PER_TOKEN;
  const chunks: Chunk[] = [];

  for (const section of sections) {
    const units = splitUnits(section.text, targetChars);
    if (units.length === 0) continue;
    if (section.title) {
      // O título fica junto do primeiro trecho, nunca sozinho no fim de um pedaço.
      const first = units[0] as Unit;
      units[0] = { text: `${section.title}\n\n${first.text}`, sep: "" };
    }
    let previous: string | null = null;
    for (const body of pack(units, targetChars)) {
      const tail = previous === null ? "" : overlapTail(previous, overlapChars);
      const text = tail ? `${tail} ${body}` : body;
      chunks.push({
        ord: chunks.length,
        title: section.title,
        page: section.page,
        text,
        tokens: estimateTokens(text),
      });
      previous = body;
    }
  }
  return chunks;
}

export function entryToChunk(entry: {
  question: string;
  variations: string[];
  answer: string;
}): Chunk {
  const lines = [`Pergunta: ${entry.question}`];
  if (entry.variations.length > 0) lines.push(`Também perguntam: ${entry.variations.join("; ")}`);
  lines.push(`Resposta: ${entry.answer}`);
  const text = lines.join("\n");
  return { ord: 0, title: entry.question, page: null, text, tokens: estimateTokens(text) };
}

/** Quebra o texto em unidades que cabem num pedaço: parágrafo, depois frase, depois palavra. */
function splitUnits(text: string, limit: number): Unit[] {
  const units: Unit[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    const p = paragraph.trim();
    if (!p) continue;
    const sep = units.length === 0 ? "" : "\n\n";
    if (p.length <= limit) {
      units.push({ text: p, sep });
      continue;
    }
    let first = true;
    for (const sentence of p.split(/(?<=[.!?…])\s+/)) {
      if (sentence.length <= limit) {
        units.push({ text: sentence, sep: first ? sep : " " });
        first = false;
        continue;
      }
      for (const word of splitWords(sentence, limit)) {
        units.push({ text: word, sep: first ? sep : " " });
        first = false;
      }
    }
  }
  return units;
}

/** Junta palavras em fatias de até `limit`; só corta uma palavra se ela sozinha passar do limite. */
function splitWords(text: string, limit: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (word.length > limit) {
      if (cur) out.push(cur);
      cur = "";
      for (let i = 0; i < word.length; i += limit) out.push(word.slice(i, i + limit));
      continue;
    }
    if (cur && cur.length + 1 + word.length > limit) {
      out.push(cur);
      cur = word;
    } else {
      cur = cur ? `${cur} ${word}` : word;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function pack(units: Unit[], limit: number): string[] {
  const bodies: string[] = [];
  let cur = "";
  for (const unit of units) {
    if (cur === "") {
      cur = unit.text;
    } else if (cur.length + unit.sep.length + unit.text.length <= limit) {
      cur += unit.sep + unit.text;
    } else {
      bodies.push(cur);
      cur = unit.text;
    }
  }
  if (cur) bodies.push(cur);
  return bodies;
}

/** Fim do pedaço anterior (~`max` caracteres) começando numa fronteira de palavra. */
function overlapTail(previous: string, max: number): string {
  if (max <= 0 || previous.length <= max) return max <= 0 ? "" : previous;
  let start = previous.length - max;
  if (!/\s/.test(previous[start - 1] ?? "")) {
    const next = previous.slice(start).search(/\s/);
    if (next === -1) return "";
    start += next;
  }
  return previous.slice(start).trim();
}
