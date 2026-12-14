import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  arr,
  connectionTester,
  getJson,
  guardedFetch,
  joinUrl,
  model,
  num,
  obj,
  str,
} from "./http.ts";
import {
  type AiSdkProvider,
  type ModelInfo,
  ProviderConfigError,
  type ProviderRecord,
} from "./types.ts";

/** Qualquer API no formato da OpenAI (Ollama, LM Studio, vLLM...). Chave opcional. */
export function openaiCompatibleProvider(rec: ProviderRecord): AiSdkProvider {
  const baseUrl = rec.baseUrl;
  if (!baseUrl) throw new ProviderConfigError("openai_compatible exige baseUrl");
  const secret = rec.secret;
  const listModels = async () => {
    const headers: Record<string, string> = secret ? { authorization: `Bearer ${secret}` } : {};
    const body = await getJson(joinUrl(baseUrl, "/models"), headers, secret);
    return arr(obj(body).data)
      .map((raw): ModelInfo | null => {
        const m = obj(raw);
        const id = str(m.id);
        if (!id) return null;
        return model(id, {
          label: str(m.name) ?? id,
          contextTokens: num(m.context_length) ?? num(m.max_model_len),
          tools: true,
        });
      })
      .filter((m): m is ModelInfo => m !== null);
  };
  return {
    type: "ai-sdk",
    listModels,
    testConnection: connectionTester(listModels, secret),
    languageModel: (modelId) =>
      createOpenAICompatible({
        name: "openai_compatible",
        baseURL: baseUrl,
        ...(secret ? { apiKey: secret } : {}),
        fetch: guardedFetch,
      }).chatModel(modelId),
  };
}
