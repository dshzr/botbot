import type { ProviderKind } from "@botbot/db";
import type { LanguageModel } from "ai";
import type { z } from "zod";

export type { ProviderKind };

/** Provedor já com o segredo descriptografado (só existe em memória, nunca em resposta/log). */
export type ProviderRecord = {
  id: string;
  workspaceId: string;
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

type ConnectionResult = { ok: true } | { ok: false; error: string };

/** Provedor de API (AI SDK): o `runTurn` conduz o laço de ferramentas. */
export interface AiSdkProvider {
  type: "ai-sdk";
  listModels(): Promise<ModelInfo[]>;
  testConnection(): Promise<ConnectionResult>;
  languageModel(modelId: string): LanguageModel;
}

/** Ferramenta do Botbot já embrulhada pelo `runTurn` (registra passos e aplica tempo limite). */
export type AgentTool = {
  name: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  execute(input: unknown): Promise<unknown>;
};

export type AgentAttemptRequest = {
  modelId: string;
  instructions: string;
  /** Histórico (dado delimitado em `<conversa>`) e mensagens novas, em texto. */
  transcript: string;
  images: { data: string; mediaType: string }[];
  tools: AgentTool[];
  effort: "low" | "medium" | "high" | null;
  maxOutputTokens: number;
  maxSteps: number;
  signal: AbortSignal;
};

export type AgentAttemptResult = {
  text: string;
  hitStepLimit: boolean;
  usage: { inputTokens: number; outputTokens: number };
};

/** Provedor-agente (assinatura): o próprio agente conduz o laço e chama as ferramentas. */
export interface AgentProvider {
  type: "agent";
  listModels(): Promise<ModelInfo[]>;
  testConnection(): Promise<ConnectionResult>;
  runAttempt(req: AgentAttemptRequest): Promise<AgentAttemptResult>;
}

export type ModelProvider = AiSdkProvider | AgentProvider;

/** A conta da assinatura não está conectada (ou a sessão expirou). Não é transitório. */
export class SubscriptionNotConnectedError extends Error {
  override name = "SubscriptionNotConnectedError";
}

export type NodeEnv = "development" | "test" | "production";

/** Ambiente passado explicitamente (a biblioteca não lê `process.env`). */
export type ProviderOptions = {
  nodeEnv: NodeEnv;
  /** Raiz dos dados do Botbot (`BOTBOT_DATA_DIR`); as credenciais das assinaturas ficam aqui. */
  dataDir: string;
  /** Só para testes: aponta binários falsos. */
  claudeBin?: string;
  codexBin?: string;
};

/** Erro de configuração (provedor não permitido, sem baseUrl, sem chave). */
export class ProviderConfigError extends Error {
  override name = "ProviderConfigError";
}
