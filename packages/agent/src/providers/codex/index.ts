import { tmpdir } from "node:os";
import { makeTurnDirs } from "../turn-dirs.ts";
import { type AgentProvider, type ModelInfo, SubscriptionNotConnectedError } from "../types.ts";
import { AppServerClient } from "./app-server-client.ts";
import { bundledCodexBin } from "./bin.ts";
import { type CodexCli, codexCli } from "./cli.ts";
import { buildEnv } from "./env.ts";
import type { ModelListResponse } from "./protocol/v2/index.ts";
import {
  denyServerRequest,
  NOT_CONNECTED_MESSAGE,
  runCodexAttempt,
  serverArgs,
} from "./run-attempt.ts";

export type { CodexCli } from "./cli.ts";

export type ChatgptSubscriptionDeps = {
  /** Pasta de credenciais do workspace (`CODEX_HOME`). */
  dirs: { codex: string };
  /** `CODEX_BIN`: só para testes. Padrão: o `codex` do `@openai/codex` fixado. */
  bin?: string;
  /** Onde nascem as pastas temporárias de cada turno; padrão: `os.tmpdir()`. */
  tmpRoot?: string;
  /** Roda o binário para `login status`/`--version`; padrão: o `codex` fixado. */
  cli?: CodexCli;
  /** Limite de `listModels` (initialize + account/read + model/list), em ms; padrão 30 s. */
  listModelsTimeoutMs?: number;
};

const LIST_MODELS_TIMEOUT_MS = 30_000;

export function chatgptSubscriptionProvider(deps: ChatgptSubscriptionDeps): AgentProvider {
  const tmpRoot = deps.tmpRoot ?? tmpdir();
  const bin = () => deps.bin ?? bundledCodexBin();
  const cli = deps.cli ?? codexCli({ bin: deps.bin, codexHome: deps.dirs.codex, tmpRoot });

  return {
    type: "agent",
    async listModels() {
      const dirs = await makeTurnDirs(tmpRoot, "botbot-codex-");
      const client = new AppServerClient({
        bin: bin(),
        args: serverArgs(),
        env: buildEnv(process.env, { home: dirs.home, codexHome: deps.dirs.codex }),
        cwd: dirs.cwd,
        handlers: { onNotification() {}, onServerRequest: denyServerRequest },
      });
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("tempo esgotado ao listar os modelos do ChatGPT")),
          deps.listModelsTimeoutMs ?? LIST_MODELS_TIMEOUT_MS,
        );
      });
      const list = async (): Promise<ModelInfo[]> => {
        await client.request("initialize", {
          clientInfo: { name: "botbot", title: null, version: "1.0.0" },
          capabilities: { experimentalApi: false, requestAttestation: false },
        });
        client.notify({ method: "initialized" });
        const account = await client.request("account/read", { refreshToken: false });
        if (!account.account) throw new SubscriptionNotConnectedError(NOT_CONNECTED_MESSAGE);
        const models: ModelInfo[] = [];
        let cursor: string | null = null;
        do {
          const page: ModelListResponse = await client.request("model/list", {
            cursor,
            limit: 100,
          });
          for (const m of page.data) {
            if (m.hidden) continue;
            models.push({
              id: m.model,
              label: m.displayName,
              contextTokens: null,
              vision: m.inputModalities.includes("image"),
              tools: true,
              priceInPerMTok: null,
              priceOutPerMTok: null,
            });
          }
          cursor = page.nextCursor;
        } while (cursor);
        return models;
      };
      try {
        return await Promise.race([list(), deadline]);
      } finally {
        clearTimeout(timer);
        await client.close();
        await dirs.dispose();
      }
    },
    async testConnection() {
      try {
        const status = await cli.loginStatus();
        return status.loggedIn ? { ok: true } : { ok: false, error: NOT_CONNECTED_MESSAGE };
      } catch {
        return { ok: false, error: "Não foi possível verificar a conta do ChatGPT" };
      }
    },
    runAttempt: (req) => runCodexAttempt({ bin: bin(), codexHome: deps.dirs.codex, tmpRoot }, req),
  };
}
