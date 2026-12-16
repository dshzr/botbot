import type { ModelInfo } from "./providers/types.ts";

/** Como a resposta foi cobrada: por token na API ou dentro da assinatura (sem custo por resposta). */
export type CostBilling = "api" | "subscription";

/** Tokens de uma resposta. */
export type CostUsage = { inputTokens: number; outputTokens: number };

/**
 * Custo em dólares de uma resposta (P7-9): `(entrada × preço de entrada + saída × preço de saída)
 * / 1e6`, arredondado a 6 casas. `null` quando o custo não é conhecido: assinatura, modelo fora
 * da lista ou sem algum dos dois preços. Tokens inválidos (negativos ou não finitos) contam zero.
 */
export function costUsd(
  usage: CostUsage,
  model: Pick<ModelInfo, "priceInPerMTok" | "priceOutPerMTok"> | null,
  billing: CostBilling,
): number | null {
  if (billing === "subscription" || !model) return null;
  const { priceInPerMTok: pin, priceOutPerMTok: pout } = model;
  if (!isPrice(pin) || !isPrice(pout)) return null;
  const tokensIn = tokens(usage.inputTokens);
  const tokensOut = tokens(usage.outputTokens);
  const raw = (tokensIn * pin + tokensOut * pout) / 1e6;
  return Math.round(raw * 1e6) / 1e6;
}

const isPrice = (p: number | null): p is number =>
  typeof p === "number" && Number.isFinite(p) && p >= 0;
const tokens = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
