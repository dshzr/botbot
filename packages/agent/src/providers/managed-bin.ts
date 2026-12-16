import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";

/**
 * CLIs das assinaturas que o painel pode atualizar (P7-10). Tabela fixa: o nome vem da rota e só
 * escolhe uma linha daqui; nada do usuário chega a um comando.
 */
export const MANAGED_CLIS = {
  claude: { pkg: "@anthropic-ai/claude-code", bin: "claude" },
  codex: { pkg: "@openai/codex", bin: "codex" },
} as const;

export type ManagedCli = keyof typeof MANAGED_CLIS;

export const isManagedCli = (name: string): name is ManagedCli => Object.hasOwn(MANAGED_CLIS, name);

/** `<BOTBOT_DATA_DIR>/bin/<cli>`: uma pasta por versão, mais os links `current` e `previous`. */
export const managedCliDir = (dataDir: string, cli: ManagedCli) => join(dataDir, "bin", cli);

/**
 * Executável da versão ativa (`<pasta>/current/<cli>`), ou `null` quando o painel nunca instalou
 * uma versão. O caminho passa pelo link `current`: cada processo novo resolve o link na hora em
 * que sobe, então a troca vale para os próximos e os que já rodam terminam na versão antiga.
 */
export function managedBin(dataDir: string, cli: ManagedCli): string | null {
  const path = join(managedCliDir(dataDir, cli), "current", MANAGED_CLIS[cli].bin);
  return existsSync(path) ? path : null;
}

/**
 * Binário de um CLI: `CLAUDE_BIN`/`CODEX_BIN` (testes e desenvolvimento) > versão ativa do painel >
 * `undefined` (o adaptador usa o fixado no `package.json`).
 */
export function resolveCliBin(
  explicit: string | undefined,
  dataDir: string,
  cli: ManagedCli,
): string | undefined {
  return explicit ?? managedBin(dataDir, cli) ?? undefined;
}

/** Versão para onde aponta um link (`current`/`previous`), ou `null`. */
export function linkedVersion(dataDir: string, cli: ManagedCli, link: "current" | "previous") {
  try {
    return basename(readlinkSync(join(managedCliDir(dataDir, cli), link)));
  } catch {
    return null;
  }
}

/**
 * Versão do CLI fixado no `package.json` (sem rodar o executável): o `claude` do Agent SDK
 * (`claudeCodeVersion`) e o `@openai/codex`. `null` se não der para ler.
 */
export function bundledCliVersion(cli: ManagedCli): string | null {
  try {
    const req = createRequire(import.meta.url);
    if (cli === "codex") {
      const pkg = JSON.parse(readFileSync(req.resolve("@openai/codex/package.json"), "utf8"));
      return typeof pkg.version === "string" ? pkg.version : null;
    }
    const sdkDir = dirname(req.resolve("@anthropic-ai/claude-agent-sdk"));
    const pkg = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8"));
    return typeof pkg.claudeCodeVersion === "string" ? pkg.claudeCodeVersion : null;
  } catch {
    return null;
  }
}
