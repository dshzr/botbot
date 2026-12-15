import { createHash } from "node:crypto";

/**
 * Identidade do visitante do widget e da página pública (ruling R-M). O navegador guarda um
 * token aleatório no `localStorage` e o manda no cabeçalho (HTTP) ou no primeiro quadro
 * (WebSocket), nunca na URL. O servidor só guarda `sha256(token)` em hex como
 * `contacts.external_id`: o token cru nunca é gravado nem vai para o log.
 */
const VISITOR_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

/** Token no formato aceito: base64url de 16 a 128 caracteres. */
export function isVisitorToken(value: unknown): value is string {
  return typeof value === "string" && VISITOR_TOKEN.test(value);
}

/** `contacts.external_id` do visitante: sha256 do token em hex. */
export function visitorExternalId(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Host (com porta, se houver) de um Origin `http(s)://…`, em minúsculas; `null` se inválido. */
function originHost(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.host.toLowerCase();
  } catch {
    return null;
  }
}

/** Host de um item de `allowedDomains` ("loja.com", "loja.com:8080" ou "https://loja.com"). */
function domainHost(entry: string): string | null {
  const trimmed = entry.trim();
  if (trimmed === "") return null;
  return originHost(trimmed.includes("://") ? trimmed : `http://${trimmed}`);
}

export type PublicOriginInput = {
  origin: string | undefined;
  channel: string;
  allowedDomains?: readonly string[] | undefined;
  /** Endereço do app web, que serve a página `/c/<slug>`. */
  webUrl: string;
};

/**
 * Origin aceito nas rotas públicas (ruling R-N):
 * - widget com domínios cadastrados: o host do Origin precisa estar na lista (sem diferenciar
 *   maiúscula, com a porta quando houver);
 * - widget sem domínios: só o WEB_URL (o widget só funciona dentro da página pública);
 * - página pública: só o WEB_URL;
 * - outros canais, Origin ausente ou inválido: recusa.
 */
export function isAllowedPublicOrigin(input: PublicOriginInput): boolean {
  if (input.origin === undefined) return false;
  const host = originHost(input.origin);
  if (!host) return false;
  const web = originHost(input.webUrl);
  if (input.channel === "pagina_publica") return host === web;
  if (input.channel !== "widget") return false;
  const domains = (input.allowedDomains ?? [])
    .map(domainHost)
    .filter((d): d is string => d !== null);
  if (domains.length === 0) return host === web;
  return domains.includes(host);
}
