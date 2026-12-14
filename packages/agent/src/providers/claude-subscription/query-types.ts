import type {
  ModelInfo,
  Options,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";

/** Parte do `Query` do Agent SDK que o Botbot usa; o `query` real é atribuível a este tipo. */
export type QueryHandle = AsyncIterable<SDKMessage> & {
  close?(): void;
  supportedModels?(): Promise<ModelInfo[]>;
};

/** Assinatura do `query` do Agent SDK (injetável nos testes). */
export type QueryFn = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options?: Options;
}) => QueryHandle;
