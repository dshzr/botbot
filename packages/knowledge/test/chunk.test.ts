import { describe, expect, it } from "vitest";
import { chunkSections, entryToChunk, estimateTokens } from "../src/index.ts";

function paragraphs(n: number, wordsPerParagraph: number): string {
  return Array.from(
    { length: n },
    (_, p) =>
      `${Array.from({ length: wordsPerParagraph }, (_, w) => `palavra${p}x${w}`).join(" ")}.`,
  ).join("\n\n");
}

describe("estimateTokens", () => {
  it("é ceil(caracteres / 4)", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });
});

describe("chunkSections", () => {
  it("texto curto vira um pedaço só", () => {
    const chunks = chunkSections([{ title: null, page: 3, text: "Olá mundo." }]);
    expect(chunks).toEqual([{ ord: 0, title: null, page: 3, text: "Olá mundo.", tokens: 3 }]);
  });

  it("texto de ~3000 tokens: pedaços de até ~900 tokens, com 100 de sobreposição e sem cortar palavras", () => {
    const text = paragraphs(25, 40); // ~12 mil caracteres ≈ 3000 tokens
    const sections = [{ title: null, page: null, text }];
    const total = estimateTokens(text);
    expect(total).toBeGreaterThan(2900);
    const chunks = chunkSections(sections);
    expect(chunks.length).toBeGreaterThan(2);
    chunks.forEach((c, i) => {
      expect(c.ord).toBe(i);
      expect(c.tokens).toBeLessThanOrEqual(900);
      expect(c.tokens).toBe(estimateTokens(c.text));
    });
    const words = new Set(text.split(/\s+/));
    for (const c of chunks) {
      for (const w of c.text.split(/\s+/)) expect(words.has(w)).toBe(true);
    }
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1]?.text ?? "";
      const cur = chunks[i]?.text ?? "";
      // abre com o fim do anterior (~100 tokens = ~400 caracteres), começando numa palavra inteira
      const tail = cur.slice(0, 380);
      expect(prev.includes(tail.slice(0, 300))).toBe(true);
      expect(prev.length - prev.indexOf(tail.slice(0, 300))).toBeLessThanOrEqual(400);
      expect(prev.length - prev.indexOf(tail.slice(0, 300))).toBeGreaterThan(300);
    }
  });

  it("prefere fronteira de parágrafo", () => {
    const text = paragraphs(10, 100); // ~1100 chars cada
    const chunks = chunkSections([{ title: null, page: null, text }], {
      targetTokens: 700,
      overlapTokens: 0,
    });
    for (const c of chunks) expect(c.text.endsWith(".")).toBe(true);
    // sem sobreposição, a concatenação reconstrói o texto
    expect(chunks.map((c) => c.text).join("\n\n")).toBe(text);
  });

  it("parágrafo gigante é dividido por frases", () => {
    const sentence = "Esta é uma frase de teste com algumas palavras.";
    const text = Array.from({ length: 100 }, () => sentence).join(" ");
    const chunks = chunkSections([{ title: null, page: null, text }], {
      targetTokens: 100,
      overlapTokens: 0,
    });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(400);
      expect(c.text.endsWith(".")).toBe(true);
      expect(c.text.startsWith("Esta")).toBe(true);
    }
  });

  it("frase gigante sem pontuação é dividida por palavras inteiras", () => {
    const text = Array.from({ length: 500 }, (_, i) => `termo${i}`).join(" ");
    const chunks = chunkSections([{ title: null, page: null, text }], {
      targetTokens: 100,
      overlapTokens: 0,
    });
    expect(chunks.length).toBeGreaterThan(1);
    const rebuilt = chunks.map((c) => c.text).join(" ");
    expect(rebuilt).toBe(text);
  });

  it("título curto fica no mesmo pedaço que o primeiro parágrafo", () => {
    const text = paragraphs(8, 100);
    const chunks = chunkSections([{ title: "Entregas", page: null, text }], {
      targetTokens: 700,
      overlapTokens: 0,
    });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.text.startsWith("Entregas\n\npalavra0x0")).toBe(true);
    for (const c of chunks) expect(c.title).toBe("Entregas");
  });

  it("não mistura seções nem repete sobreposição entre elas; ord segue contínuo", () => {
    const chunks = chunkSections([
      { title: "A", page: 1, text: "Texto da seção A." },
      { title: "B", page: 2, text: "Texto da seção B." },
    ]);
    expect(chunks.map((c) => [c.ord, c.title, c.page])).toEqual([
      [0, "A", 1],
      [1, "B", 2],
    ]);
    expect(chunks[1]?.text).toBe("B\n\nTexto da seção B.");
  });

  it("palavra maior que o limite é a única coisa que pode ser cortada", () => {
    const chunks = chunkSections([{ title: null, page: null, text: "x".repeat(1000) }], {
      targetTokens: 100,
      overlapTokens: 0,
    });
    expect(chunks.map((c) => c.text.length)).toEqual([400, 400, 200]);
  });
});

describe("entryToChunk", () => {
  it("junta pergunta, variações e resposta num pedaço", () => {
    const chunk = entryToChunk({
      question: "Qual o horário?",
      variations: ["Que horas abrem?", "Até que horas?"],
      answer: "Das 9h às 18h.",
    });
    expect(chunk.text).toBe(
      "Pergunta: Qual o horário?\nTambém perguntam: Que horas abrem?; Até que horas?\nResposta: Das 9h às 18h.",
    );
    expect(chunk).toMatchObject({ ord: 0, page: null, tokens: estimateTokens(chunk.text) });
  });

  it("sem variações omite a linha", () => {
    expect(entryToChunk({ question: "P?", variations: [], answer: "R." }).text).toBe(
      "Pergunta: P?\nResposta: R.",
    );
  });
});
