import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundledCodexBin } from "./bin.ts";
import { buildEnv } from "./env.ts";

export type CodexCli = {
  loginStatus(): Promise<{ loggedIn: boolean }>;
  version(): Promise<string>;
};

type CliOptions = {
  /** `CODEX_BIN`: só para testes com binário falso. Padrão: o do `@openai/codex` fixado. */
  bin?: string;
  codexHome: string;
  tmpRoot?: string;
};

type Run = { stdout: string; stderr: string; code: number };

function run(bin: string, args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env, timeout: 30_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout, stderr, code: 0 });
      const code = (err as NodeJS.ErrnoException & { code?: unknown }).code;
      if (typeof code === "number") return resolve({ stdout, stderr, code });
      reject(err);
    });
  });
}

/** Roda o `codex` com o ambiente da lista de permissão, `CODEX_HOME` isolado e `HOME` vazio. */
export function codexCli(opts: CliOptions): CodexCli {
  const exec = async (args: string[]): Promise<Run> => {
    const tmpRoot = opts.tmpRoot ?? tmpdir();
    await mkdir(tmpRoot, { recursive: true });
    const home = await mkdtemp(join(tmpRoot, "botbot-codex-cli-"));
    try {
      const env = buildEnv(process.env, { home, codexHome: opts.codexHome });
      return await run(opts.bin ?? bundledCodexBin(), args, env);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  };
  return {
    async version() {
      const { stdout, code } = await exec(["--version"]);
      const text = stdout.trim();
      if (code !== 0 || !text) throw new Error("não foi possível obter a versão do Codex");
      return text;
    },
    async loginStatus() {
      // `codex login status`: sai com 0 quando há login e com 1 ("Not logged in") quando não há.
      const { stdout, stderr, code } = await exec(["login", "status"]);
      if (code === 0) return { loggedIn: true };
      if (/not logged in/i.test(`${stdout}\n${stderr}`)) return { loggedIn: false };
      throw new Error("resposta inesperada do `codex login status`");
    },
  };
}
