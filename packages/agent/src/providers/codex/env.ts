const FALLBACK_PATH = "/usr/local/bin:/usr/bin:/bin";

/** Nome da variável que leva o token da ponte MCP (por turno, não é segredo do servidor). */
export const MCP_TOKEN_ENV = "BOTBOT_MCP_TOKEN";

/**
 * Ambiente do processo `codex`: lista de permissão explícita. Nada além disto passa — em especial
 * `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` e as variáveis do servidor. `CODEX_HOME` é a pasta de
 * credenciais do workspace; a configuração do usuário (`~/.codex`) nunca é carregada.
 */
export function buildEnv(
  base: NodeJS.ProcessEnv,
  dirs: { home: string; codexHome: string },
  mcpToken?: string,
): Record<string, string> {
  return {
    PATH: base.PATH || FALLBACK_PATH,
    HOME: dirs.home,
    CODEX_HOME: dirs.codexHome,
    ...(mcpToken ? { [MCP_TOKEN_ENV]: mcpToken } : {}),
  };
}
