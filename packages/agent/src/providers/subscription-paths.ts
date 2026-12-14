import { mkdirSync } from "node:fs";
import { join } from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Pastas de credenciais da assinatura de um workspace
 * (`<dataDir>/subscriptions/<workspaceId>/{claude,codex}`), criadas com `0700`.
 * O Botbot nunca lê o conteúdo delas.
 */
export function subscriptionDirs(
  dataDir: string,
  workspaceId: string,
): { claude: string; codex: string } {
  if (!UUID.test(workspaceId)) throw new Error("workspaceId inválido");
  const base = join(dataDir, "subscriptions", workspaceId);
  const dirs = { claude: join(base, "claude"), codex: join(base, "codex") };
  for (const dir of [dirs.claude, dirs.codex]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dirs;
}
