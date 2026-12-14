import type { ProviderKind } from "@botbot/db";
import type { LanguageModel } from "ai";

export type { ProviderKind };

/** Provedor já com o segredo descriptografado (só existe em memória, nunca em resposta/log). */
export type ProviderRecord = {
  id: string;
  kind: ProviderKind;
  baseUrl: string | null;
  secret: string | null;
};

export type ModelInfo = {
  id: string;
  label: string;
  contextTokens: number | null;
  vision: boolean;
  tools: boolean;
  priceInPerMTok: number | null;
  priceOutPerMTok: number | null;
};

export interface ModelProvider {
  listModels(): Promise<ModelInfo[]>;
  testConnection(): Promise<{ ok: true } | { ok: false; error: string }>;
  languageModel(modelId: string): LanguageModel;
}

export type NodeEnv = "development" | "test" | "production";

/** Ambiente passado explicitamente (a biblioteca não lê `process.env`). */
export type ProviderOptions = { nodeEnv: NodeEnv };

/** Erro de configuração (provedor não permitido, sem baseUrl, sem chave). */
export class ProviderConfigError extends Error {
  override name = "ProviderConfigError";
}
