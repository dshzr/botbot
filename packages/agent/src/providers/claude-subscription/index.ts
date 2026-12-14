import type { AgentProvider } from "../types.ts";

export type ClaudeSubscriptionOptions = { configDir: string; claudeBin?: string };

/** Implementada na Task 2. */
export function claudeSubscriptionProvider(_opts: ClaudeSubscriptionOptions): AgentProvider {
  throw new Error("assinatura do Claude: não implementado");
}
