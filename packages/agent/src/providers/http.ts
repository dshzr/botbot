import type { ModelInfo, ModelProvider, ProviderRecord } from "./types.ts";

const TIMEOUT_MS = 15_000;
const MAX_ERROR_CHARS = 300;

/** Troca toda ocorrência do segredo (e de prefixos/sufixos longos dele) por "••••". */
export function redactSecret(text: string, secret: string | null | undefined): string {
  if (!secret) return text;
  let out = text.split(secret).join("••••");
  // Partes de 8+ caracteres do segredo (ex.: provedor que ecoa a chave cortada).
  if (secret.length >= 12) {
    for (const part of [secret.slice(0, -4), secret.slice(4)]) {
      out = out.split(part).join("••••");
    }
  }
  return out;
}

/**
 * `fetch` que nunca segue redirecionamento: a chave vai só para o host configurado.
 * Usado também nos provedores do AI SDK.
 */
export const noRedirectFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, redirect: "error" });

/** Junta a base (sem `/` final) com o caminho. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`;
}

function upstreamMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const err = parsed.error;
    if (typeof err === "string") return err;
    if (
      err &&
      typeof err === "object" &&
      typeof (err as { message?: unknown }).message === "string"
    ) {
      return (err as { message: string }).message;
    }
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // corpo não-JSON
  }
  return body;
}

/** GET JSON com a chave nos headers; erros viram mensagens sem o segredo. */
export async function getJson(
  url: string,
  headers: Record<string, string>,
  secret: string | null,
): Promise<unknown> {
  let res: Response;
  try {
    res = await noRedirectFetch(url, {
      headers: { accept: "application/json", ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const cause =
      err instanceof Error && err.cause instanceof Error ? `: ${err.cause.message}` : "";
    const msg = err instanceof Error ? `${err.message}${cause}` : String(err);
    throw new Error(redactSecret(`Falha de rede ao falar com o provedor (${msg})`, secret));
  }
  const text = await res.text();
  if (!res.ok) {
    const detail = upstreamMessage(text).trim().slice(0, MAX_ERROR_CHARS);
    throw new Error(
      redactSecret(`Provedor respondeu HTTP ${res.status}${detail ? `: ${detail}` : ""}`, secret),
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Resposta do provedor não é JSON");
  }
}

/** Monta `testConnection` em cima de `listModels` (mensagem já sem o segredo). */
export function connectionTester(
  listModels: ModelProvider["listModels"],
  secret: string | null,
): ModelProvider["testConnection"] {
  return async () => {
    try {
      await listModels();
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: redactSecret(msg, secret) };
    }
  };
}

export function requireSecret(rec: ProviderRecord): string {
  if (!rec.secret) throw new Error("Provedor sem chave configurada");
  return rec.secret;
}

export const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
export const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export function model(id: string, over: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id,
    label: id,
    contextTokens: null,
    vision: false,
    tools: false,
    priceInPerMTok: null,
    priceOutPerMTok: null,
    ...over,
  };
}
