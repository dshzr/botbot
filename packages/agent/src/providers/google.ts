import { createGoogle } from "@ai-sdk/google";
import {
  arr,
  connectionTester,
  getJson,
  joinUrl,
  model,
  noRedirectFetch,
  num,
  obj,
  requireSecret,
  str,
} from "./http.ts";
import type { ModelInfo, ModelProvider, ProviderRecord } from "./types.ts";

export const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const MAX_PAGES = 10;

export function googleProvider(rec: ProviderRecord): ModelProvider {
  const baseUrl = rec.baseUrl ?? GOOGLE_BASE_URL;
  const listModels = async () => {
    const secret = requireSecret(rec);
    const out: ModelInfo[] = [];
    let pageToken: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const qs = new URLSearchParams({ pageSize: "1000" });
      if (pageToken) qs.set("pageToken", pageToken);
      // Chave no header (nunca na URL, que pode acabar em log).
      const body = obj(
        await getJson(joinUrl(baseUrl, `/models?${qs}`), { "x-goog-api-key": secret }, secret),
      );
      for (const raw of arr(body.models)) {
        const m = obj(raw);
        const name = str(m.name);
        if (!name || !arr(m.supportedGenerationMethods).includes("generateContent")) continue;
        const id = name.replace(/^models\//, "");
        const gemini = id.startsWith("gemini");
        out.push(
          model(id, {
            label: str(m.displayName) ?? id,
            contextTokens: num(m.inputTokenLimit),
            vision: gemini,
            tools: gemini,
          }),
        );
      }
      pageToken = str(body.nextPageToken);
      if (!pageToken) break;
    }
    return out;
  };
  return {
    listModels,
    testConnection: connectionTester(listModels, rec.secret),
    languageModel: (modelId) =>
      createGoogle({ apiKey: requireSecret(rec), baseURL: baseUrl, fetch: noRedirectFetch })(
        modelId,
      ),
  };
}
