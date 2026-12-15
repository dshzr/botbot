import type { AttendantConfig } from "@botbot/core";
import type { z } from "zod";
import type { ModelProvider } from "../providers/types.ts";

/** Mensagem de uma conversa, independente de canal. */
export type ChatMessage = {
  role: "contact" | "attendant" | "human";
  text: string;
  at: Date;
  images?: { url: string; mediaType: string }[];
};

/** Ferramenta extra oferecida ao modelo (FAQ no Plano 2, conectores no Plano 6). */
export type BotTool = {
  description: string;
  inputSchema: z.ZodTypeAny;
  execute(input: unknown): Promise<unknown>;
  /**
   * Tem efeito colateral (HTTP que não é `GET`, MCP): o resultado de sucesso fica no cache do
   * turno e uma nova tentativa com os mesmos argumentos reusa em vez de chamar de novo.
   */
  reuseOnRetry?: boolean;
  /**
   * Tempo limite próprio (conectores), que a ferramenta já aplica abortando a chamada. O turno
   * usa `timeoutMs + 2 s` como teto externo em vez do `toolTimeoutMs` padrão.
   */
  timeoutMs?: number;
};

export type TurnInput = {
  config: AttendantConfig;
  attendantName: string;
  provider: ModelProvider;
  fallbackProvider: ModelProvider | null;
  /** Mais antigo primeiro, já gravado. */
  history: ChatMessage[];
  /** Bloco novo do contato. */
  incoming: ChatMessage[];
  /** Trechos de referência (FAQ); dados, não instruções. */
  extraContext: string[];
  tools: Record<string, BotTool>;
  /** Orçamento de contexto em tokens estimados (padrão 24000). */
  contextTokenBudget: number;
};

export type TurnStep = {
  type: "tool_call";
  name: string;
  input: unknown;
  output: unknown;
  error: string | null;
  ms: number;
  /** Resultado reaproveitado de uma tentativa anterior do mesmo turno (a ferramenta não rodou). */
  reused?: boolean;
};

export type TurnResult = {
  replyText: string;
  handoff: { reason: string } | null;
  close: boolean;
  steps: TurnStep[];
  usage: { inputTokens: number; outputTokens: number };
  model: string;
  usedFallback: boolean;
  status: "ok" | "fallback" | "error";
  error: string | null;
  /** Provedores que lançaram `SubscriptionNotConnectedError` no turno (vazio se nenhum). */
  notConnected: ("primary" | "fallback")[];
  /** Trechos do FAQ usados no turno; preenchido pela rota, não pelo `runTurn`. */
  knowledge?: { chunkId: string; sourceTitle: string | null; score: number }[];
};
