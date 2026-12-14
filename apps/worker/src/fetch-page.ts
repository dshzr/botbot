import { UnsafeBaseUrlError } from "@botbot/agent";
import { htmlToSections, type Section } from "@botbot/knowledge";

export const MAX_PAGE_BYTES = 5 * 1024 * 1024;
export const PAGE_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

export type PageErrorCode =
  "url_nao_permitida" | "pagina_grande_demais" | "tipo_nao_suportado" | "pagina_indisponivel";

export class PageError extends Error {
  override name = "PageError";
  readonly code: PageErrorCode;
  constructor(code: PageErrorCode) {
    super(code);
    this.code = code;
  }
}

/**
 * Baixa uma página `http(s)` (até 5 MB em streaming, 15 s no total) e a divide em seções.
 * Quem protege a rede é o `fetchImpl` (em produção, `createGuardedFetch({ allowPrivate: false })`).
 * Redirecionamentos são seguidos à mão (até 5), cada salto passando de novo pelo `fetchImpl`,
 * então um redirecionamento para endereço interno é recusado como `url_nao_permitida`.
 */
export async function fetchPage(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ title: string | null; sections: Section[] }> {
  const signal = AbortSignal.timeout(PAGE_TIMEOUT_MS);
  try {
    let current = parseHttpUrl(url);
    for (let hop = 0; ; hop++) {
      const res = await fetchImpl(current.href, {
        redirect: "manual",
        signal,
        headers: { accept: "text/html, text/plain;q=0.9" },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
        await res.body?.cancel().catch(() => {});
        if (hop >= MAX_REDIRECTS) throw new PageError("pagina_indisponivel");
        current = parseHttpUrl(new URL(res.headers.get("location") as string, current).href);
        continue;
      }
      return await readPage(res, signal);
    }
  } catch (err) {
    throw toPageError(err);
  }
}

function parseHttpUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new PageError("url_nao_permitida");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new PageError("url_nao_permitida");
  return u;
}

function toPageError(err: unknown): PageError {
  if (err instanceof PageError) return err;
  for (let e: unknown = err, i = 0; e && i < 5; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof UnsafeBaseUrlError) return new PageError("url_nao_permitida");
  }
  return new PageError("pagina_indisponivel");
}

async function readPage(res: Response, signal: AbortSignal) {
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new PageError("pagina_indisponivel");
  }
  const type = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (type !== "text/html" && type !== "text/plain") {
    await res.body?.cancel().catch(() => {});
    throw new PageError("tipo_nao_suportado");
  }
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_PAGE_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new PageError("pagina_grande_demais");
  }
  if (!res.body) throw new PageError("pagina_indisponivel");

  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PAGE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new PageError("pagina_grande_demais");
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.byteLength;
  }
  const charset = /charset=([^;\s]+)/i.exec(res.headers.get("content-type") ?? "")?.[1];
  const body = decode(bytes, charset);
  if (type === "text/plain") {
    const text = body.replace(/\r\n?/g, "\n").trim();
    return { title: null, sections: text ? [{ title: null, page: null, text }] : [] };
  }
  const sections = htmlToSections(body, null);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1]?.replace(/\s+/g, " ").trim();
  return { title: title || sections[0]?.title || null, sections };
}

function decode(bytes: Uint8Array, charset: string | undefined): string {
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
