/**
 * Ferramenta HTTP de um conector, independente do banco (a Task 1 do Plano 6 mapeia as linhas
 * de `connector_tools` + `connectors.allowed_hosts` para este tipo).
 */
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type HttpToolHeader = {
  name: string;
  /** Valor fixo; `null` quando vem de `secretRef`. */
  value: string | null;
  /** Nome do segredo no mapa `secrets` (cifrado no banco); `null` para valor fixo. */
  secretRef: string | null;
};

export type HttpToolDef = {
  /** `[a-z0-9_]{1,48}`. */
  name: string;
  description: string;
  /** JSON Schema (objeto) dos argumentos que o modelo manda. */
  inputSchema: Record<string, unknown>;
  method: HttpMethod;
  /** URL com `{{variavel}}`; cada valor entra com `encodeURIComponent`. */
  urlTemplate: string;
  headers: HttpToolHeader[];
  /** Modelo JSON do corpo (`"{{x}}"` inteiro vira o valor tipado); `null` sem corpo. */
  bodyTemplate: unknown | null;
  /** 1000–30000 ms. */
  timeoutMs: number;
  /** Hosts permitidos: exato (sem diferenciar maiúsculas) ou `*.dominio` (só subdomínios). */
  allowedHosts: string[];
};

/** Códigos de erro que o modelo recebe. */
export type HttpToolErrorCode =
  | "dominio_nao_permitido"
  | "endereco_nao_permitido"
  | "tempo_esgotado"
  | "resposta_grande_demais"
  | "argumentos_invalidos"
  | "falha_http";

/** Resultado de sucesso: JSON parseado quando a resposta é JSON, senão texto (já cortado). */
export type HttpToolSuccess = { status: number; body: unknown };

/** Resultado de erro: curto, em pt-BR, sem segredos. `status` só em `falha_http` com resposta. */
export type HttpToolFailure = {
  erro: HttpToolErrorCode;
  mensagem: string;
  status?: number;
  body?: unknown;
};

export type HttpToolResult = HttpToolSuccess | HttpToolFailure;

export const isHttpToolFailure = (r: unknown): r is HttpToolFailure =>
  typeof r === "object" && r !== null && "erro" in r && "mensagem" in r;
