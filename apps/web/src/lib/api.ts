/**
 * Cliente da API para o navegador. As chamadas vão para `/api/*` na mesma origem do painel
 * (o Next reescreve para a API), com o cookie de sessão.
 */

export class ApiError extends Error {
  readonly status: number;
  /** Código de erro da API (`error` no corpo) ou `network_error` / `http_<status>`. */
  readonly code: string;
  /** Corpo de erro já lido (ex.: `issues`/`fields` de validação). */
  readonly body: unknown;

  constructor(status: number, code: string, body?: unknown) {
    super(`${status} ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

type ApiInit = Omit<RequestInit, "body"> & {
  /** Objeto vira JSON; string/FormData etc. vão como estão. */
  body?: unknown;
  /** Em 401, manda para `/entrar` (padrão `true` no painel). */
  redirectOn401?: boolean;
};

export type Fetcher = typeof fetch;

/** Navegação em 401 (trocável nos testes). */
export const navigation = {
  toLogin(): void {
    if (typeof window !== "undefined" && window.location.pathname !== "/entrar") {
      window.location.assign("/entrar");
    }
  },
};

function codeOf(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const b = body as { error?: unknown; code?: unknown };
    if (typeof b.error === "string" && b.error) return b.error;
    if (typeof b.code === "string" && b.code) return b.code;
  }
  return `http_${status}`;
}

async function readBody(res: Response): Promise<unknown> {
  if (res.status === 204) return undefined;
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function isPlainBody(body: unknown): boolean {
  return (
    body !== undefined &&
    body !== null &&
    typeof body === "object" &&
    !(body instanceof FormData) &&
    !(body instanceof Blob) &&
    !(body instanceof URLSearchParams) &&
    !(body instanceof ArrayBuffer)
  );
}

/**
 * `fetch` da API: inclui o cookie, serializa JSON e lança `ApiError { status, code }` em
 * qualquer resposta fora de 2xx (ou falha de rede, com status 0).
 */
export async function apiFetch<T>(
  path: string,
  init: ApiInit = {},
  fetcher: Fetcher = fetch,
): Promise<T> {
  // Só a API do Botbot, sempre relativa: nada de URL absoluta (o cookie iria junto para outro host).
  if (!path.startsWith("/api/"))
    throw new Error(`apiFetch: caminho deve começar com /api/ (${path})`);
  const { body, redirectOn401 = true, headers, ...rest } = init;
  const h = new Headers(headers);
  let payload: BodyInit | undefined;
  if (isPlainBody(body)) {
    h.set("content-type", "application/json");
    payload = JSON.stringify(body);
  } else {
    payload = body as BodyInit | undefined;
  }
  if (!h.has("accept")) h.set("accept", "application/json");

  let res: Response;
  try {
    res = await fetcher(path, { ...rest, headers: h, body: payload, credentials: "include" });
  } catch {
    throw new ApiError(0, "network_error");
  }
  const data = await readBody(res);
  if (!res.ok) {
    if (res.status === 401 && redirectOn401) navigation.toLogin();
    throw new ApiError(res.status, codeOf(data, res.status), data);
  }
  return data as T;
}

/** Mensagem em português para mostrar ao usuário. */
export function errorMessage(err: unknown, fallback = "Algo deu errado. Tente de novo."): string {
  if (!(err instanceof ApiError)) return fallback;
  switch (err.code) {
    case "network_error":
      return "Sem conexão com o servidor.";
    case "INVALID_EMAIL_OR_PASSWORD":
      return "E-mail ou senha incorretos.";
    case "INVALID_PASSWORD":
      return "Senha atual incorreta.";
    case "PASSWORD_TOO_SHORT":
      return "A senha precisa ter ao menos 8 caracteres.";
    case "unauthorized":
      return "Sua sessão expirou. Entre de novo.";
    case "forbidden":
      return "Você não tem permissão para isso.";
    case "invalid_setup_token":
      return "Token de configuração inválido.";
    case "owner_exists":
      return "O painel já foi configurado. Entre com sua conta.";
    case "invalid_body":
      return "Confira os campos destacados.";
    case "ferramenta_invalida":
      return "Uma ferramenta escolhida não existe mais. Recarregue a página e escolha de novo.";
    case "base_url_not_allowed":
      return "Esse endereço não é permitido.";
    case "secret_required_on_baseurl_change":
      return "Ao trocar a URL base, digite a chave de API de novo: a chave guardada não é enviada para outro endereço.";
    case "provider_not_allowed":
      return "Esse tipo de provedor não está disponível.";
    case "not_found":
      return "Não encontrado.";
    case "provider_em_uso":
      return "Este provedor é usado nos embeddings do FAQ. Troque o provedor em Configurações > Embeddings antes de apagá-lo.";
  }
  if (err.status === 429) return "Muitas tentativas. Espere um minuto e tente de novo.";
  if (err.status >= 500) return "O servidor falhou. Tente de novo em instantes.";
  return fallback;
}

/** Campos inválidos de uma resposta 400 da API (`fields` ou `issues[].path`). */
export function invalidFields(err: unknown): string[] {
  if (!(err instanceof ApiError) || err.status !== 400) return [];
  const b = err.body as { fields?: unknown; issues?: unknown } | undefined;
  if (Array.isArray(b?.fields)) return b.fields.filter((f): f is string => typeof f === "string");
  if (Array.isArray(b?.issues)) {
    return b.issues
      .map((i) => (i && typeof i === "object" ? (i as { path?: unknown }).path : undefined))
      .filter((p): p is string => typeof p === "string");
  }
  return [];
}
