import { type FetchedPage, fetchBody, fetchPage, PageError } from "./fetch-page.ts";

/**
 * Leitura de um site para o Copiloto (Plano 9, P9-1): a home e as páginas do MESMO domínio com
 * cara de "sobre", serviços, produtos, preços, contato, FAQ, entrega e horário. Usa o mesmo
 * `fetchPage` das fontes URL (o `fetchImpl` é quem bloqueia IP privado e metadados, a cada
 * redirecionamento) e respeita o `robots.txt`.
 */

export const SITE_DEFAULT_PAGES = 8;
export const SITE_MAX_PAGES = 20;
export const SITE_PAGE_CHARS = 6_000;
export const SITE_TOTAL_CHARS = 40_000;
export const SITE_TIMEOUT_MS = 60_000;
/** Agente informado no `robots.txt` (grupo `*` vale quando não há um próprio). */
export const SITE_USER_AGENT = "BotbotCopiloto";

export type SitePage = { url: string; titulo: string | null; texto: string };
export type SiteResult = { paginas: SitePage[]; truncado: boolean };

export type SiteErrorCode =
  "url_invalida" | "endereco_bloqueado" | "site_indisponivel" | "sem_conteudo";

export class SiteError extends Error {
  override name = "SiteError";
  readonly code: SiteErrorCode;
  constructor(code: SiteErrorCode) {
    super(code);
    this.code = code;
  }
}

export type ReadSiteOptions = {
  fetchImpl: typeof fetch;
  maxPages?: number;
  pageChars?: number;
  totalChars?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
};

/** Palavras que dão prioridade a uma página (caminho ou texto do link), na ordem de interesse. */
const PRIORITY: RegExp[] = [
  /sobre|quem[-_ ]?somos|about|empresa|institucional|nossa[-_ ]?hist/i,
  /servi[cç]o|services?|o[-_ ]?que[-_ ]?fazemos|solu[cç]/i,
  /produto|products?|loja|shop|card[aá]pio|menu/i,
  /pre[cç]o|pricing|prices?|planos?|valores|tabela|or[cç]amento/i,
  /faq|perguntas|d[uú]vidas|ajuda|help/i,
  /entrega|frete|delivery|envio|shipping/i,
  /hor[aá]rio|funcionamento|hours|atendimento/i,
  /contato|contact|fale[-_ ]?conosco|localiza|endere[cç]o|onde[-_ ]?estamos/i,
];

/** Arquivos que não são página. */
const NOT_PAGE =
  /\.(pdf|jpe?g|png|gif|webp|svg|ico|css|js|json|xml|zip|rar|mp[34]|mov|avi|docx?|xlsx?|pptx?)$/i;

const baseHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

export async function readSite(rawUrl: string, opts: ReadSiteOptions): Promise<SiteResult> {
  const start = parseStart(rawUrl);
  const maxPages = clamp(opts.maxPages ?? SITE_DEFAULT_PAGES, 1, SITE_MAX_PAGES);
  const pageChars = opts.pageChars ?? SITE_PAGE_CHARS;
  const totalChars = opts.totalChars ?? SITE_TOTAL_CHARS;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? SITE_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  const host = baseHost(start.hostname);
  const sameSite = (u: URL) => baseHost(u.hostname) === host;

  const robots = await loadRobots(start, opts.fetchImpl, signal);

  const paginas: SitePage[] = [];
  let truncado = false;
  let used = 0;
  const seen = new Set<string>();
  // Fila: a home primeiro; depois os links do site, os prioritários na frente.
  const queue: { url: string; score: number; order: number }[] = [
    { url: start.href, score: -1, order: 0 },
  ];
  let order = 1;
  let homeError: SiteErrorCode | null = null;

  while (queue.length > 0 && !signal.aborted) {
    if (paginas.length >= maxPages || used >= totalChars) {
      truncado = true;
      break;
    }
    queue.sort((a, b) => a.score - b.score || a.order - b.order);
    const next = queue.shift();
    if (!next) break;
    const key = normalize(next.url);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!robots(new URL(next.url).pathname)) continue;

    let page: FetchedPage;
    try {
      page = await fetchPage(next.url, opts.fetchImpl, { signal });
    } catch (err) {
      if (next.score === -1) homeError = toSiteCode(err);
      continue;
    }
    const final = new URL(page.url);
    if (!sameSite(final)) continue; // redirecionou para outro domínio
    seen.add(normalize(page.url));

    const full = page.sections
      .map((s) => (s.title ? `${s.title}\n${s.text}` : s.text))
      .join("\n\n")
      .trim();
    if (full) {
      const room = Math.min(pageChars, totalChars - used);
      const texto = full.length > room ? `${full.slice(0, room).trimEnd()} […]` : full;
      if (full.length > room) truncado = true;
      used += Math.min(full.length, room);
      paginas.push({ url: page.url, titulo: page.title, texto });
    }

    for (const link of page.links) {
      let u: URL;
      try {
        u = new URL(link.url);
      } catch {
        continue;
      }
      if (!sameSite(u) || NOT_PAGE.test(u.pathname) || u.username || u.password) continue;
      if (seen.has(normalize(u.href))) continue;
      const hay = `${decodeSafe(u.pathname)} ${link.text}`;
      const idx = PRIORITY.findIndex((re) => re.test(hay));
      queue.push({ url: u.href, score: idx === -1 ? PRIORITY.length : idx, order: order++ });
    }
  }
  if (signal.aborted) truncado = true;

  if (paginas.length === 0) {
    throw new SiteError(homeError ?? (signal.aborted ? "site_indisponivel" : "sem_conteudo"));
  }
  return { paginas, truncado };
}

function parseStart(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new SiteError("url_invalida");
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) {
    throw new SiteError("url_invalida");
  }
  u.hash = "";
  return u;
}

function toSiteCode(err: unknown): SiteErrorCode {
  if (err instanceof PageError && err.code === "url_nao_permitida") return "endereco_bloqueado";
  return "site_indisponivel";
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.trunc(n)));

/** Chave de visita: sem âncora e sem a barra final. */
function normalize(url: string): string {
  const u = new URL(url);
  u.hash = "";
  const path = u.pathname.replace(/\/+$/, "") || "/";
  return `${baseHost(u.hostname)}${u.port ? `:${u.port}` : ""}${path}${u.search}`;
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * `robots.txt` do site: grupos do nosso agente ou, sem eles, do `*`; `Allow`/`Disallow` por
 * prefixo, a regra mais longa vence (empate: `Allow`). Sem arquivo ou com erro: tudo liberado.
 */
async function loadRobots(
  start: URL,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<(path: string) => boolean> {
  let body = "";
  try {
    const res = await fetchBody(new URL("/robots.txt", start).href, fetchImpl, "text/plain", {
      signal,
    });
    if (baseHost(new URL(res.url).hostname) !== baseHost(start.hostname)) return () => true;
    body = res.body;
  } catch {
    // Sem robots.txt (ou bloqueado/indisponível): segue; a home falha com o código certo.
    return () => true;
  }
  return parseRobots(body, SITE_USER_AGENT);
}

export function parseRobots(body: string, agent: string): (path: string) => boolean {
  type Rule = { allow: boolean; path: string };
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = (m[1] ?? "").toLowerCase();
    const value = (m[2] ?? "").trim();
    if (field === "user-agent") {
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if ((field === "allow" || field === "disallow") && current) {
      if (value) current.rules.push({ allow: field === "allow", path: value });
      else if (field === "disallow") current.rules.push({ allow: true, path: "/" });
    }
  }
  const mine = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const matches = (path: string, pattern: string) => {
    const anchored = pattern.endsWith("$");
    const re = new RegExp(
      `^${pattern
        .replace(/\$$/, "")
        .split("*")
        .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")}${anchored ? "$" : ""}`,
    );
    return re.test(path);
  };
  return (path: string) => {
    let best: Rule | null = null;
    for (const r of rules) {
      if (!matches(path, r.path)) continue;
      if (
        !best ||
        r.path.length > best.path.length ||
        (r.path.length === best.path.length && r.allow)
      ) {
        best = r;
      }
    }
    return best ? best.allow : true;
  };
}
