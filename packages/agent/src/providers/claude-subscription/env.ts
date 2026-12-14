export type ClaudeEnvDirs = {
  /** `HOME` do processo: pasta vazia e descartável do turno. */
  home: string;
  /** Credenciais da assinatura do workspace (`CLAUDE_CONFIG_DIR`). */
  claudeConfigDir: string;
};

const FALLBACK_PATH = "/usr/local/bin:/usr/bin:/bin";

/**
 * Ambiente do processo `claude`: lista de permissão explícita. Nada além disto passa — em
 * especial `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY` e as variáveis do servidor.
 */
export function buildEnv(base: NodeJS.ProcessEnv, dirs: ClaudeEnvDirs): Record<string, string> {
  return {
    PATH: base.PATH || FALLBACK_PATH,
    HOME: dirs.home,
    CLAUDE_CONFIG_DIR: dirs.claudeConfigDir,
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
}
