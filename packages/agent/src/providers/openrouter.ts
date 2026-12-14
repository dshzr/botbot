import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import {
  arr,
  connectionTester,
  getJson,
  guardedFetch,
  joinUrl,
  model,
  num,
  obj,
  requireSecret,
  str,
} from "./http.ts";
import type { AiSdkProvider, ModelInfo, ProviderRecord } from "./types.ts";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** Preço do OpenRouter vem em USD por token, como string ("0.000003"); "-1" = variável. */
function perMillion(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : Number.NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  return Number((n * 1_000_000).toFixed(6));
}

export function toModelInfo(raw: unknown): ModelInfo | null {
  const m = obj(raw);
  const id = str(m.id);
  if (!id) return null;
  const pricing = obj(m.pricing);
  const inputs = arr(obj(m.architecture).input_modalities);
  return model(id, {
    label: str(m.name) ?? id,
    contextTokens: num(m.context_length),
    vision: inputs.includes("image"),
    tools: arr(m.supported_parameters).includes("tools"),
    priceInPerMTok: perMillion(pricing.prompt),
    priceOutPerMTok: perMillion(pricing.completion),
  });
}

export function openrouterProvider(rec: ProviderRecord): AiSdkProvider {
  const baseUrl = rec.baseUrl ?? OPENROUTER_BASE_URL;
  const listModels = async () => {
    const secret = requireSecret(rec);
    const body = await getJson(
      joinUrl(baseUrl, "/models"),
      { authorization: `Bearer ${secret}` },
      secret,
    );
    return arr(obj(body).data)
      .map(toModelInfo)
      .filter((m): m is ModelInfo => m !== null);
  };
  return {
    type: "ai-sdk",
    listModels,
    testConnection: connectionTester(listModels, rec.secret),
    languageModel: (modelId) =>
      createOpenRouter({
        apiKey: requireSecret(rec),
        baseURL: baseUrl,
        compatibility: "strict",
        fetch: guardedFetch,
      }).chat(modelId),
  };
}
