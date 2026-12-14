/** Formato público de um provedor (GET /api/providers): nunca traz a chave, só `••••1234`. */
export type Provider = {
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string | null;
  secretPreview: string | null;
  status: "unknown" | "ok" | "error";
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Tipos oferecidos no painel (`fake` existe só nos testes da API). */
export const PROVIDER_KINDS = [
  { kind: "openrouter", label: "OpenRouter", needsBaseUrl: false },
  { kind: "anthropic", label: "Anthropic", needsBaseUrl: false },
  { kind: "openai", label: "OpenAI", needsBaseUrl: false },
  { kind: "google", label: "Google", needsBaseUrl: false },
  { kind: "openai_compatible", label: "Compatível com OpenAI", needsBaseUrl: true },
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number]["kind"] | "fake";

export function kindLabel(kind: string): string {
  return PROVIDER_KINDS.find((k) => k.kind === kind)?.label ?? kind;
}

export function needsBaseUrl(kind: string): boolean {
  return PROVIDER_KINDS.find((k) => k.kind === kind)?.needsBaseUrl ?? false;
}

/** Corpo do `PATCH /api/providers/:id`. */
export type ProviderPatch = { name?: string; baseUrl?: string; secret?: string | null };

const trimSlash = (url: string) => url.trim().replace(/\/+$/, "");

/**
 * Monta o PATCH da edição a partir do formulário. Só vai o que mudou. Chave vazia = mantém a
 * atual (`secret` omitido); chave digitada = substitui. Trocar a URL base exige chave nova
 * (a API recusa mandar a chave guardada para outro endereço) — a não ser que o provedor não
 * tenha chave, quando vai `secret: null` e continua sem chave.
 */
export function buildProviderPatch(
  current: Provider,
  input: { name: string; baseUrl: string; secret: string },
): { ok: true; body: ProviderPatch } | { ok: false; error: "secret_required_on_baseurl_change" } {
  const body: ProviderPatch = {};
  const name = input.name.trim();
  if (name !== current.name) body.name = name;
  const secret = input.secret.trim();
  if (secret) body.secret = secret;

  if (needsBaseUrl(current.kind)) {
    const baseUrl = trimSlash(input.baseUrl);
    if (baseUrl !== trimSlash(current.baseUrl ?? "")) {
      body.baseUrl = baseUrl;
      if (!secret) {
        if (current.secretPreview) return { ok: false, error: "secret_required_on_baseurl_change" };
        body.secret = null;
      }
    }
  }
  return { ok: true, body };
}
