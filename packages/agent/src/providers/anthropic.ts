import { createAnthropic } from "@ai-sdk/anthropic";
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

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";
const ANTHROPIC_VERSION = "2023-06-01";
const MAX_PAGES = 10;

export function anthropicProvider(rec: ProviderRecord): AiSdkProvider {
  const baseUrl = rec.baseUrl ?? ANTHROPIC_BASE_URL;
  const listModels = async () => {
    const secret = requireSecret(rec);
    const out: ModelInfo[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const qs = new URLSearchParams({ limit: "1000" });
      if (after) qs.set("after_id", after);
      const body = obj(
        await getJson(
          joinUrl(baseUrl, `/models?${qs}`),
          { "x-api-key": secret, "anthropic-version": ANTHROPIC_VERSION },
          secret,
        ),
      );
      for (const raw of arr(body.data)) {
        const m = obj(raw);
        const id = str(m.id);
        if (!id) continue;
        // Todos os modelos Claude da API atual aceitam imagem e ferramentas.
        out.push(
          model(id, {
            label: str(m.display_name) ?? id,
            contextTokens: num(m.max_input_tokens),
            vision: true,
            tools: true,
          }),
        );
      }
      after = body.has_more === true ? str(body.last_id) : null;
      if (!after) break;
    }
    return out;
  };
  return {
    type: "ai-sdk",
    listModels,
    testConnection: connectionTester(listModels, rec.secret),
    languageModel: (modelId) =>
      createAnthropic({ apiKey: requireSecret(rec), baseURL: baseUrl, fetch: guardedFetch })(
        modelId,
      ),
  };
}
