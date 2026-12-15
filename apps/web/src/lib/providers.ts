import { ApiError, errorMessage } from "./api";

/**
 * Formato público de um provedor (GET /api/providers): nunca traz a chave, só `••••1234`.
 * Assinaturas (Claude/ChatGPT) trazem o status do CLI (`ok` | `nao_conectado` | `erro`), a conta
 * (no ChatGPT sempre `null`), a versão do CLI e quando o aviso de risco foi aceito.
 */
export type Provider = {
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string | null;
  secretPreview: string | null;
  status: "unknown" | "ok" | "error" | "nao_conectado" | "erro";
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  account?: string | null;
  cliVersion?: string | null;
  riskAcknowledgedAt?: string | null;
};

/** Tipos oferecidos no painel (`fake` existe só nos testes da API). */
export const PROVIDER_KINDS = [
  { kind: "openrouter", label: "OpenRouter", needsBaseUrl: false },
  { kind: "anthropic", label: "Anthropic", needsBaseUrl: false },
  { kind: "openai", label: "OpenAI", needsBaseUrl: false },
  { kind: "google", label: "Google", needsBaseUrl: false },
  { kind: "openai_compatible", label: "Compatível com OpenAI", needsBaseUrl: true },
] as const;

/** As duas assinaturas: `param` é o `:kind` das rotas /api/subscriptions. */
export const SUBSCRIPTIONS = [
  { param: "claude", kind: "claude_subscription", title: "Conta do Claude", brand: "Claude" },
  { param: "chatgpt", kind: "chatgpt_subscription", title: "Conta do ChatGPT", brand: "ChatGPT" },
] as const;

export type Subscription = (typeof SUBSCRIPTIONS)[number];
export type SubscriptionParam = Subscription["param"];
export type SubscriptionKind = Subscription["kind"];

export type ProviderKind = (typeof PROVIDER_KINDS)[number]["kind"] | SubscriptionKind | "fake";

export function isSubscriptionKind(kind: string): kind is SubscriptionKind {
  return SUBSCRIPTIONS.some((s) => s.kind === kind);
}

export function kindLabel(kind: string): string {
  const sub = SUBSCRIPTIONS.find((s) => s.kind === kind);
  if (sub) return `Assinatura do ${sub.brand}`;
  return PROVIDER_KINDS.find((k) => k.kind === kind)?.label ?? kind;
}

/** `GET /api/subscriptions/:kind`: existe com ou sem provedor no banco. */
export type SubscriptionInfo = {
  kind: SubscriptionParam;
  providerId: string | null;
  status: "not_connected" | "connected" | "error";
  /** No ChatGPT sempre `null`. */
  account: string | null;
  cliVersion: string | null;
  riskAcknowledgedAt: string | null;
  lastError: string | null;
};

export type SubscriptionStatusView = {
  tone: "ok" | "off" | "error";
  label: string;
  /** Motivo do erro (o `lastError` do banco), quando houver. */
  detail: string | null;
};

/** Status do cartão: Não conectada, Conectada (como <conta>) ou Erro. `null` = ainda carregando. */
export function subscriptionStatus(info: SubscriptionInfo | null): SubscriptionStatusView {
  if (info?.status === "connected") {
    return {
      tone: "ok",
      label: info.account ? `Conectada como ${info.account}` : "Conectada",
      detail: null,
    };
  }
  if (info?.status === "error") {
    return { tone: "error", label: "Erro", detail: info.lastError };
  }
  return { tone: "off", label: "Não conectada", detail: null };
}

/** Linha da versão do CLI no cartão; `null` enquanto carrega. */
export function cliVersionLabel(info: SubscriptionInfo | null): string | null {
  if (!info) return null;
  return info.cliVersion ? `Versão do CLI ${info.cliVersion}` : "Versão indisponível";
}

/** Nome do provedor nos seletores de modelo: a assinatura ganha o selo "Assinatura". */
export function providerOptionLabel(provider: Provider): string {
  return isSubscriptionKind(provider.kind) ? `${provider.name} · Assinatura` : provider.name;
}

const serverMessage = (err: ApiError): string | null => {
  const b = err.body as { message?: unknown } | undefined;
  return typeof b?.message === "string" && b.message ? b.message : null;
};

/** Mensagem em português para os erros do login de assinatura. */
export function loginErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "login_encerrado") return "Este login já terminou. Comece de novo.";
    if (err.code === "aviso_de_risco_pendente") {
      return "Confirme o aviso de risco antes de conectar.";
    }
    if (err.status === 502) {
      return serverMessage(err) ?? "Não foi possível iniciar o login. Tente de novo.";
    }
    if (err.status === 404) {
      return "Este login foi substituído por outro ou não existe mais. Comece de novo.";
    }
    if (err.status === 400) {
      return "Código inválido. Cole o código exatamente como aparece, numa linha só.";
    }
  }
  return errorMessage(err);
}

/** O login não serve mais (encerrado, substituído, não iniciou): só resta começar de novo. */
export function loginNeedsRestart(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.code === "login_encerrado" || err.status === 404 || err.status === 502)
  );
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
