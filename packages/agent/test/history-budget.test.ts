import { describe, expect, it } from "vitest";
import { type ChatMessage, estimateTokens, trimHistory } from "../src/index.ts";

const msg = (i: number, text = "x".repeat(40)): ChatMessage => ({
  role: i % 2 === 0 ? "contact" : "attendant",
  text: `${String(i).padStart(2, "0")}${text}`,
  at: new Date(2026, 0, 1, 0, i),
});

describe("trimHistory", () => {
  it("com 50 mensagens e orçamento para 10, devolve as 10 mais recentes em ordem", () => {
    const history = Array.from({ length: 50 }, (_, i) => msg(i));
    const kept = trimHistory(history, 10 * 10, () => 10);
    expect(kept).toHaveLength(10);
    expect(kept).toEqual(history.slice(40));
  });

  it("não inclui mensagem mais antiga que não cabe, mesmo que uma mais antiga ainda coubesse", () => {
    const history = [msg(0, "a"), msg(1, "b".repeat(400)), msg(2, "c")];
    const kept = trimHistory(history, 20, estimateTokens);
    expect(kept).toEqual([history[2]]);
  });

  it("orçamento zero ou negativo → nada do histórico", () => {
    expect(trimHistory([msg(0)], 0, () => 1)).toEqual([]);
    expect(trimHistory([msg(0)], -5, () => 1)).toEqual([]);
  });

  it("estimateTokens = ceil(caracteres / 4)", () => {
    expect(estimateTokens({ role: "contact", text: "abcde", at: new Date() })).toBe(2);
    expect(estimateTokens({ role: "contact", text: "", at: new Date() })).toBe(0);
  });
});
