import { describe, expect, it } from "vitest";
import { MAX_PART_CHARS, planSend, typingBaseMs } from "../src/index.ts";

/** Gerador fixo: devolve os valores em ciclo. */
const seq =
  (...values: number[]) =>
  () => {
    const v = values.shift() ?? 0.5;
    values.push(v);
    return v;
  };

/** Parágrafo de ~`size` caracteres em frases curtas, sem palavra repetida nas bordas. */
function paragraph(tag: string, size: number): string {
  const words: string[] = [];
  let i = 0;
  while (words.join(" ").length < size) {
    words.push(`${tag}${i}${i % 9 === 8 ? "." : ""}`);
    i++;
  }
  return `${words.join(" ")}.`;
}

/** Palavras do texto (a junção das partes tem que ter exatamente as mesmas, na mesma ordem). */
const wordsOf = (s: string) => s.split(/\s+/).filter(Boolean);

describe("planSend", () => {
  it("texto curto sai numa parte só, sem pausa", () => {
    const plan = planSend("Oi! Tudo bem?", seq(0.5));
    expect(plan.parts).toEqual(["Oi! Tudo bem?"]);
    expect(plan.typingMs).toHaveLength(1);
    expect(plan.pausesMs).toEqual([]);
  });

  it("1500 caracteres em 3 parágrafos → 3 partes, nenhuma corta palavra", () => {
    const text = [paragraph("a", 495), paragraph("b", 495), paragraph("c", 495)].join("\n\n");
    expect(text.length).toBeGreaterThanOrEqual(1490);
    const plan = planSend(text, seq(0.5));
    expect(plan.parts).toHaveLength(3);
    for (const part of plan.parts) {
      expect(part.length).toBeLessThanOrEqual(MAX_PART_CHARS);
      expect(part).toBe(part.trim());
    }
    expect(plan.parts[0]?.startsWith("a0")).toBe(true);
    expect(plan.parts[1]?.startsWith("b0")).toBe(true);
    expect(plan.parts[2]?.startsWith("c0")).toBe(true);
    expect(wordsOf(plan.parts.join(" "))).toEqual(wordsOf(text));
    expect(plan.typingMs).toHaveLength(3);
    expect(plan.pausesMs).toHaveLength(2);
  });

  it("parágrafos curtos se juntam até o limite", () => {
    const text = [paragraph("a", 200), paragraph("b", 200), paragraph("c", 500)].join("\n\n");
    const plan = planSend(text, seq(0.5));
    expect(plan.parts).toHaveLength(2);
    expect(plan.parts[0]).toContain("\n\n");
    expect(plan.parts[1]?.startsWith("c0")).toBe(true);
  });

  it("parágrafo grande divide por frase; frase gigante divide entre palavras", () => {
    const longParagraph = paragraph("f", 1600);
    const plan = planSend(longParagraph, seq(0.5));
    expect(plan.parts.length).toBeGreaterThanOrEqual(3);
    for (const part of plan.parts) {
      expect(part.length).toBeLessThanOrEqual(MAX_PART_CHARS);
      // Divide em fim de frase sempre que dá.
      expect(part.endsWith(".")).toBe(true);
    }
    expect(wordsOf(plan.parts.join(" "))).toEqual(wordsOf(longParagraph));

    const noStops = Array.from({ length: 300 }, (_, i) => `palavra${i}`).join(" ");
    const words = planSend(noStops, seq(0.5));
    expect(words.parts.length).toBeGreaterThan(1);
    for (const part of words.parts) expect(part.length).toBeLessThanOrEqual(MAX_PART_CHARS);
    expect(wordsOf(words.parts.join(" "))).toEqual(wordsOf(noStops));
  });

  it("palavra maior que o limite fica inteira numa parte", () => {
    const url = `https://exemplo.com/${"x".repeat(800)}`;
    const plan = planSend(`Veja: ${url} ok`, seq(0.5));
    expect(plan.parts.some((p) => p.includes(url))).toBe(true);
    expect(wordsOf(plan.parts.join(" "))).toEqual(["Veja:", url, "ok"]);
  });

  it("digitando: min(8000, 1200 + 35 × caracteres) com ±25%; pausas de 1 a 3 s", () => {
    expect(typingBaseMs(10)).toBe(1550);
    expect(typingBaseMs(400)).toBe(8000);
    const text = [paragraph("a", 495), paragraph("b", 60), paragraph("c", 495)].join("\n\n");
    for (const r of [0, 0.25, 0.5, 0.999]) {
      const plan = planSend(text, () => r);
      plan.parts.forEach((part, i) => {
        const base = typingBaseMs(part.length);
        expect(plan.typingMs[i]).toBeGreaterThanOrEqual(Math.floor(base * 0.75));
        expect(plan.typingMs[i]).toBeLessThanOrEqual(Math.ceil(base * 1.25));
      });
      for (const p of plan.pausesMs) {
        expect(p).toBeGreaterThanOrEqual(1000);
        expect(p).toBeLessThanOrEqual(3000);
      }
    }
    // Extremos do sorteio: -25% e +25% (quase), 1 s e 3 s (quase).
    const low = planSend("Oi", () => 0);
    expect(low.typingMs[0]).toBe(Math.round(typingBaseMs(2) * 0.75));
    const pauses = planSend(text, () => 0).pausesMs;
    expect(pauses.every((p) => p === 1000)).toBe(true);
    const high = planSend(text, () => 0.999).pausesMs;
    expect(high.every((p) => p >= 2990)).toBe(true);
  });

  it("rand fixo dá o mesmo plano; rand diferente dá tempos diferentes (nunca fixo)", () => {
    const text = [paragraph("a", 495), paragraph("b", 495), paragraph("c", 495)].join("\n\n");
    const a = planSend(text, seq(0.1, 0.7, 0.3, 0.9, 0.5));
    const b = planSend(text, seq(0.1, 0.7, 0.3, 0.9, 0.5));
    expect(a).toEqual(b);
    const c = planSend(text, seq(0.8, 0.2, 0.6, 0.4, 0.05));
    expect(c.parts).toEqual(a.parts);
    expect(c.typingMs).not.toEqual(a.typingMs);
    expect(c.pausesMs).not.toEqual(a.pausesMs);
    // Dentro do mesmo plano as pausas também variam.
    expect(new Set(a.pausesMs).size).toBe(a.pausesMs.length);
  });

  it("texto vazio ou só espaços → nenhuma parte", () => {
    expect(planSend("   ", seq(0.5))).toEqual({ parts: [], typingMs: [], pausesMs: [] });
  });
});
