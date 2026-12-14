import { createOpenAI } from "@ai-sdk/openai";
import {
  arr,
  connectionTester,
  getJson,
  joinUrl,
  model,
  noRedirectFetch,
  obj,
  requireSecret,
  str,
} from "./http.ts";
import type { ModelInfo, ModelProvider, ProviderRecord } from "./types.ts";

export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/** Modelos que não conversam (embeddings, áudio, imagem, moderação, legados). */
const NOT_CHAT =
  /embedding|tts|whisper|transcribe|dall-e|gpt-image|moderation|davinci|babbage|sora/;

export function openaiProvider(rec: ProviderRecord): ModelProvider {
  const baseUrl = rec.baseUrl ?? OPENAI_BASE_URL;
  const listModels = async () => {
    const secret = requireSecret(rec);
    const body = await getJson(
      joinUrl(baseUrl, "/models"),
      { authorization: `Bearer ${secret}` },
      secret,
    );
    // A API só devolve o id: contexto, preço e visão ficam desconhecidos.
    return arr(obj(body).data)
      .map((raw) => str(obj(raw).id))
      .filter((id): id is string => id !== null && !NOT_CHAT.test(id))
      .map((id): ModelInfo => model(id, { tools: true }));
  };
  return {
    listModels,
    testConnection: connectionTester(listModels, rec.secret),
    languageModel: (modelId) =>
      createOpenAI({ apiKey: requireSecret(rec), baseURL: baseUrl, fetch: noRedirectFetch })(
        modelId,
      ),
  };
}
