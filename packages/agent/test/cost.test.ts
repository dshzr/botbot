import { describe, expect, it } from "vitest";
import { costUsd } from "../src/index.ts";

const priced = { priceInPerMTok: 3, priceOutPerMTok: 15 };

describe("costUsd (P7-9)", () => {
  it("com preço: (entrada × preço + saída × preço) / 1e6", () => {
    expect(costUsd({ inputTokens: 1000, outputTokens: 500 }, priced, "api")).toBe(0.0105);
    expect(costUsd({ inputTokens: 1_000_000, outputTokens: 0 }, priced, "api")).toBe(3);
  });

  it("arredonda a 6 casas", () => {
    // 1 × 3 + 1 × 15 = 18 / 1e6 = 0.000018
    expect(costUsd({ inputTokens: 1, outputTokens: 1 }, priced, "api")).toBe(0.000018);
    // 1 × 0.15 / 1e6 = 0.00000015 → 0
    expect(
      costUsd(
        { inputTokens: 1, outputTokens: 0 },
        { priceInPerMTok: 0.15, priceOutPerMTok: 0.6 },
        "api",
      ),
    ).toBe(0);
    // 7 × 0.15 / 1e6 = 0.00000105 → 0.000001
    expect(
      costUsd(
        { inputTokens: 7, outputTokens: 0 },
        { priceInPerMTok: 0.15, priceOutPerMTok: 0.6 },
        "api",
      ),
    ).toBe(0.000001);
  });

  it("sem preço (modelo desconhecido ou preço nulo) → null", () => {
    expect(costUsd({ inputTokens: 10, outputTokens: 10 }, null, "api")).toBeNull();
    expect(
      costUsd(
        { inputTokens: 10, outputTokens: 10 },
        { priceInPerMTok: null, priceOutPerMTok: 15 },
        "api",
      ),
    ).toBeNull();
    expect(
      costUsd(
        { inputTokens: 10, outputTokens: 10 },
        { priceInPerMTok: 3, priceOutPerMTok: null },
        "api",
      ),
    ).toBeNull();
  });

  it("assinatura → null mesmo com preço", () => {
    expect(costUsd({ inputTokens: 1000, outputTokens: 500 }, priced, "subscription")).toBeNull();
  });

  it("preço zero (modelo local) custa 0; tokens inválidos contam zero", () => {
    expect(
      costUsd(
        { inputTokens: 500, outputTokens: 500 },
        { priceInPerMTok: 0, priceOutPerMTok: 0 },
        "api",
      ),
    ).toBe(0);
    expect(costUsd({ inputTokens: -5, outputTokens: Number.NaN }, priced, "api")).toBe(0);
  });
});
