import { assertSafeBaseUrl, UnsafeBaseUrlError } from "./ssrf.ts";
import type { ModelInfo, ModelProvider, ProviderRecord } from "./types.ts";

const TIMEOUT_MS = 15_000;
const MAX_ERROR_CHARS = 300;
/** Limite do corpo da resposta do provedor (listas de modelos cabem com folga). */
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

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

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * `fetch` usado sempre que a chave é enviada (listagem e provedores do AI SDK): confere o host
 * (`assertSafeBaseUrl`: link-local e metadados de nuvem bloqueados) e nunca segue
 * redirecionamento, então a chave só vai para o host configurado.
 */
export const guardedFetch: typeof fetch = async (input, init) => {
  await assertSafeBaseUrl(urlOf(input));
  return fetch(input, { ...init, redirect: "error" });
};

/** Junta a base (sem `/` final) com o caminho. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`;
}

/** Só a mensagem de erro em JSON (`error`, `error.message` ou `message`); nunca o corpo cru. */
function upstreamMessage(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const err = parsed.error;
    if (typeof err === "string") return err;
    const nested = err && typeof err === "object" ? (err as { message?: unknown }).message : null;
    if (typeof nested === "string") return nested;
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // corpo não-JSON: não é refletido
  }
  return null;
}

/** Lê o corpo com limite de tamanho; passou do limite, cancela e lança. */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel();
    throw new Error("response_too_large");
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new Error("response_too_large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * GET JSON com a chave nos headers. Erros não refletem o corpo do provedor: só a mensagem
 * JSON (sem o segredo, até 300 caracteres) ou `HTTP <status>`; falha de rede vira
 * `connection_failed`.
 */
export async function getJson(
  url: string,
  headers: Record<string, string>,
  secret: string | null,
): Promise<unknown> {
  let res: Response;
  try {
    res = await guardedFetch(url, {
      headers: { accept: "application/json", ...headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof UnsafeBaseUrlError) throw err;
    throw new Error("connection_failed");
  }
  let text: string;
  try {
    text = await readCapped(res, MAX_RESPONSE_BYTES);
  } catch (err) {
    if (err instanceof Error && err.message === "response_too_large") throw err;
    throw new Error("connection_failed");
  }
  if (!res.ok) {
    const detail = redactSecret(upstreamMessage(text)?.trim() ?? "", secret).slice(
      0,
      MAX_ERROR_CHARS,
    );
    throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("invalid_response");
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
