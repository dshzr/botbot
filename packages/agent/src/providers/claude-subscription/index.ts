import { tmpdir } from "node:os";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { AgentProvider, ModelInfo } from "../types.ts";
import { type ClaudeCli, claudeCli } from "./cli.ts";
import type { QueryFn } from "./query-types.ts";
import {
  isolatedOptions,
  makeTurnDirs,
  NOT_CONNECTED_MESSAGE,
  runClaudeAttempt,
} from "./run-attempt.ts";

export type { ClaudeCli } from "./cli.ts";
export type { QueryFn } from "./query-types.ts";

export type ClaudeSubscriptionDeps = {
  /** Pasta de credenciais do workspace (`CLAUDE_CONFIG_DIR`). */
  dirs: { claude: string };
  /** `query` do Agent SDK; padrão: o real. */
  query?: QueryFn;
  /** Roda o binário para `auth status`/`--version`; padrão: o `claude` do Agent SDK. */
  cli?: ClaudeCli;
  /** Onde nascem as pastas temporárias de cada turno; padrão: `os.tmpdir()`. */
  tmpRoot?: string;
  /** `CLAUDE_BIN`: só para testes. Padrão: o `claude` que vem com o Agent SDK fixado. */
  bin?: string;
  /** Prazo para listar os modelos (padrão 30 s); vencido, o processo morre e a pasta é apagada. */
  listModelsTimeoutMs?: number;
};

const LIST_MODELS_TIMEOUT_MS = 30_000;

export function claudeSubscriptionProvider(deps: ClaudeSubscriptionDeps): AgentProvider {
  const query: QueryFn = deps.query ?? (sdkQuery as unknown as QueryFn);
  const tmpRoot = deps.tmpRoot ?? tmpdir();
  const cli = deps.cli ?? claudeCli({ bin: deps.bin, configDir: deps.dirs.claude, tmpRoot });

  return {
    type: "agent",
    async listModels() {
      // Só o processo de controle é necessário: nenhuma mensagem é enviada.
      const dirs = await makeTurnDirs(tmpRoot);
      const controller = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error("tempo esgotado ao listar os modelos do Claude");
          controller.abort(err);
          reject(err);
        }, deps.listModelsTimeoutMs ?? LIST_MODELS_TIMEOUT_MS);
      });
      let release: () => void = () => {};
      const idle = new Promise<void>((resolve) => {
        release = resolve;
      });
      let q: ReturnType<QueryFn> | undefined;
      try {
        q = query({
          prompt: {
            [Symbol.asyncIterator]: () => ({
              next: () => idle.then(() => ({ done: true as const, value: undefined })),
            }),
          },
          options: {
            ...isolatedOptions({ claudeDir: deps.dirs.claude, bin: deps.bin, dirs, tools: [] }),
            abortController: controller,
          },
        });
        const models = (await Promise.race([q.supportedModels?.() ?? [], deadline])) ?? [];
        return models.map(
          (m): ModelInfo => ({
            id: m.value,
            label: m.displayName,
            contextTokens: null,
            vision: true,
            tools: true,
            priceInPerMTok: null,
            priceOutPerMTok: null,
          }),
        );
      } finally {
        clearTimeout(timer);
        release();
        // `close()` mata o processo do `claude`; o abort cobre o caso de ele ainda estar subindo.
        q?.close?.();
        if (!controller.signal.aborted) controller.abort();
        await dirs.dispose();
      }
    },
    async testConnection() {
      try {
        const status = await cli.authStatus();
        return status.loggedIn ? { ok: true } : { ok: false, error: NOT_CONNECTED_MESSAGE };
      } catch {
        return { ok: false, error: "Não foi possível verificar a conta do Claude" };
      }
    },
    runAttempt: (req) =>
      runClaudeAttempt({ query, claudeDir: deps.dirs.claude, bin: deps.bin, tmpRoot }, req),
  };
}
