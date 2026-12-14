import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEnv } from "./env.ts";

export type ClaudeCli = {
  authStatus(): Promise<{ loggedIn: boolean; account: string | null }>;
  version(): Promise<string>;
};

/**
 * `claude` que acompanha o Agent SDK fixado: o SDK traz o executável nativo em um pacote por
 * plataforma (`@anthropic-ai/claude-agent-sdk-<so>-<arch>/claude`), resolvido a partir do próprio SDK.
 */
export function bundledClaudeBin(): string {
  const sdkRequire = createRequire(
    createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk"),
  );
  const { platform, arch } = process;
  const base = `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`;
  const names = platform === "linux" ? [base, `${base}-musl`] : [base];
  const exe = platform === "win32" ? "claude.exe" : "claude";
  for (const name of names) {
    try {
      const path = sdkRequire.resolve(`${name}/${exe}`);
      if (existsSync(path)) return path;
    } catch {
      // tenta o próximo candidato
    }
  }
  throw new Error("executável do Claude não encontrado (pacote da plataforma do Agent SDK)");
}

type CliOptions = {
  /** `CLAUDE_BIN`: só para testes com binário falso. Padrão: o do Agent SDK. */
  bin?: string;
  configDir: string;
  tmpRoot?: string;
};

type Run = { stdout: string; code: number };

function run(bin: string, args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env, timeout: 30_000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (!err) return resolve({ stdout, code: 0 });
      const code = (err as NodeJS.ErrnoException & { code?: unknown }).code;
      // Saída diferente de zero ainda traz o JSON (ex.: `auth status` desconectado sai com 1).
      if (typeof code === "number") return resolve({ stdout, code });
      reject(err);
    });
  });
}

/** Roda o `claude` com o ambiente da lista de permissão e um `HOME` vazio e descartável. */
export function claudeCli(opts: CliOptions): ClaudeCli {
  const exec = async (args: string[]): Promise<Run> => {
    const tmpRoot = opts.tmpRoot ?? tmpdir();
    await mkdir(tmpRoot, { recursive: true });
    const home = await mkdtemp(join(tmpRoot, "botbot-claude-cli-"));
    try {
      const env = buildEnv(process.env, { home, claudeConfigDir: opts.configDir });
      return await run(opts.bin ?? bundledClaudeBin(), args, env);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  };
  return {
    async version() {
      const { stdout, code } = await exec(["--version"]);
      const text = stdout.trim();
      if (code !== 0 || !text) throw new Error("não foi possível obter a versão do Claude");
      return text;
    },
    async authStatus() {
      const { stdout } = await exec(["auth", "status", "--json"]);
      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        throw new Error("resposta inesperada do `claude auth status`");
      }
      const data = (parsed ?? {}) as { loggedIn?: unknown; email?: unknown };
      if (typeof data.loggedIn !== "boolean") {
        throw new Error("resposta inesperada do `claude auth status`");
      }
      return {
        loggedIn: data.loggedIn,
        account: data.loggedIn && typeof data.email === "string" ? data.email : null,
      };
    },
  };
}
