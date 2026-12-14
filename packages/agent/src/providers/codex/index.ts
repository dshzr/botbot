import type { AgentProvider } from "../types.ts";

export type ChatgptSubscriptionOptions = { codexHome: string; codexBin?: string };

/** Implementada na Task 3. */
export function chatgptSubscriptionProvider(_opts: ChatgptSubscriptionOptions): AgentProvider {
  throw new Error("assinatura do ChatGPT: não implementado");
}
