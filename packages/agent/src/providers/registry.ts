import { anthropicProvider } from "./anthropic.ts";
import { claudeSubscriptionProvider } from "./claude-subscription/index.ts";
import { chatgptSubscriptionProvider } from "./codex/index.ts";
import { fakeProvider } from "./fake.ts";
import { googleProvider } from "./google.ts";
import { resolveCliBin } from "./managed-bin.ts";
import { openaiProvider } from "./openai.ts";
import { openaiCompatibleProvider } from "./openai-compatible.ts";
import { openrouterProvider } from "./openrouter.ts";
import { subscriptionDirs } from "./subscription-paths.ts";
import {
  type ModelProvider,
  type NodeEnv,
  ProviderConfigError,
  type ProviderKind,
  type ProviderOptions,
  type ProviderRecord,
} from "./types.ts";

/** `fake` só existe em `NODE_ENV=test`; os demais tipos valem em qualquer ambiente. */
export function isProviderKindAllowed(kind: ProviderKind, nodeEnv: NodeEnv): boolean {
  return kind !== "fake" || nodeEnv === "test";
}

export function createProvider(rec: ProviderRecord, opts: ProviderOptions): ModelProvider {
  if (!isProviderKindAllowed(rec.kind, opts.nodeEnv)) {
    throw new ProviderConfigError(`provedor "${rec.kind}" não permitido neste ambiente`);
  }
  switch (rec.kind) {
    case "openrouter":
      return openrouterProvider(rec);
    case "anthropic":
      return anthropicProvider(rec);
    case "openai":
      return openaiProvider(rec);
    case "google":
      return googleProvider(rec);
    case "openai_compatible":
      return openaiCompatibleProvider(rec);
    case "claude_subscription":
      return claudeSubscriptionProvider({
        dirs: { claude: subscriptionDirs(opts.dataDir, rec.workspaceId).claude },
        bin: resolveCliBin(opts.claudeBin, opts.dataDir, "claude"),
      });
    case "chatgpt_subscription":
      return chatgptSubscriptionProvider({
        dirs: { codex: subscriptionDirs(opts.dataDir, rec.workspaceId).codex },
        bin: resolveCliBin(opts.codexBin, opts.dataDir, "codex"),
      });
    case "fake":
      return fakeProvider();
    default: {
      const never: never = rec.kind;
      throw new ProviderConfigError(`tipo de provedor desconhecido: ${String(never)}`);
    }
  }
}
