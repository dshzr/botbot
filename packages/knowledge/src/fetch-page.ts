import { UnsafeBaseUrlError } from "@botbot/agent";
import { load } from "cheerio";
import { htmlToSections } from "./html.ts";
import type { Section } from "./types.ts";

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

export type PageLink = { url: string; text: string };
export type FetchedPage = {
  /** URL final, depois dos redirecionamentos. */
  url: string;
  title: string | null;
  sections: Section[];
  /** Links `<a href>` absolutos (http/https, sem `#`), na ordem do documento. Só em HTML. */
  links: PageLink[];
};
export type FetchPageOptions = {
  /** Cancela junto com o tempo limite da página (ex.: o tempo total do `ler_site`). */
  signal?: AbortSignal;
};

/**
 * Baixa uma página `http(s)` (até 5 MB em streaming, 15 s no total) e a divide em seções.
 * Quem protege a rede é o `fetchImpl` (em produção, `createGuardedFetch({ allowPrivate: false })`).
 * Redirecionamentos são seguidos à mão (até 5), cada salto passando de novo pelo `fetchImpl`,
 * então um redirecionamento para endereço interno é recusado como `url_nao_permitida`.
 */
export async function fetchPage(
  url: string,
  fetchImpl: typeof fetch,
  opts: FetchPageOptions = {},
): Promise<FetchedPage> {
  const {
    url: finalUrl,
    type,
    body,
  } = await fetchBody(url, fetchImpl, "text/html, text/plain;q=0.9", opts);
  if (type === "text/plain") {
    const text = body.replace(/\r\n?/g, "\n").trim();
    return {
      url: finalUrl,
      title: null,
      sections: text ? [{ title: null, page: null, text }] : [],
      links: [],
    };
  }
  const sections = htmlToSections(body, null);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1]?.replace(/\s+/g, " ").trim();
  return {
    url: finalUrl,
    title: title || sections[0]?.title || null,
    sections,
    links: pageLinks(body, finalUrl),
  };
}

/**
 * Baixa o corpo (HTML ou texto) com as mesmas proteções de `fetchPage`. Usado também para o
 * `robots.txt`.
 */
export async function fetchBody(
  url: string,
  fetchImpl: typeof fetch,
  accept: string,
  opts: FetchPageOptions = {},
): Promise<{ url: string; type: string; body: string }> {
  const timeout = AbortSignal.timeout(PAGE_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  try {
    let current = parseHttpUrl(url);
    for (let hop = 0; ; hop++) {
      const res = await fetchImpl(current.href, {
        redirect: "manual",
        signal,
        headers: { accept },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
        await res.body?.cancel().catch(() => {});
        if (hop >= MAX_REDIRECTS) throw new PageError("pagina_indisponivel");
        current = parseHttpUrl(new URL(res.headers.get("location") as string, current).href);
        continue;
      }
      return { url: current.href, ...(await readBody(res, signal)) };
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

async function readBody(res: Response, signal: AbortSignal) {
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
  return { type, body: decode(bytes, charset) };
}

/** Links absolutos da página (sem âncora, sem duplicados), com o texto do link. */
function pageLinks(html: string, base: string): PageLink[] {
  const $ = load(html);
  const seen = new Set<string>();
  const out: PageLink[] = [];
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href") ?? "";
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      return;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    u.hash = "";
    if (seen.has(u.href)) return;
    seen.add(u.href);
    out.push({ url: u.href, text: $(el).text().replace(/\s+/g, " ").trim().slice(0, 200) });
  });
  return out;
}

function decode(bytes: Uint8Array, charset: string | undefined): string {
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
