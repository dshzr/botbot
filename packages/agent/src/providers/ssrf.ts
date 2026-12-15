import { lookup as dnsLookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
import { Agent, buildConnector, type Dispatcher, fetch as undiciFetch } from "undici";

/**
 * Proteção mínima do `baseUrl` (definido só pelo dono autenticado): bloqueia link-local e os
 * endereços de metadados de nuvem. Rede privada e loopback continuam PERMITIDOS (Ollama na
 * rede do Docker e no Mac em dev).
 *
 * Contra DNS rebinding, a conexão passa por um `Agent` do undici cujo `connect.lookup` resolve
 * o host, recusa se QUALQUER endereço for bloqueado e conecta só nos endereços conferidos
 * (`createGuardedDispatcher`). `assertSafeBaseUrl` fica como pré-checagem para erros claros
 * (400 no cadastro). Reutilizável pela ferramenta HTTP do Plano 6.
 */

export class UnsafeBaseUrlError extends Error {
  override name = "UnsafeBaseUrlError";
  constructor() {
    super("base_url_not_allowed");
  }
}

export type LookupAll = (host: string) => Promise<{ address: string }[]>;

const defaultLookup: LookupAll = (host) => dnsLookup(host, { all: true, verbatim: true });

/** Nomes de metadados (GCP). Nomes que só resolvem para link-local já caem na resolução. */
const BLOCKED_NAMES = new Set(["metadata.google.internal", "metadata"]);

/** Metadados fora de 169.254/16: Alibaba Cloud e Oracle Cloud. */
const BLOCKED_V4 = new Set(["100.100.100.200", "192.0.0.192"]);

const normalizeHost = (host: string) =>
  host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

function parseV4(a: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** IPv6 em 8 grupos de 16 bits (aceita `::` e IPv4 embutido no fim). */
function parseV6(a: string): number[] | null {
  let s = a.split("%")[0] ?? "";
  const tailV4 = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (tailV4?.[1]) {
    const v4 = parseV4(tailV4[1]);
    if (!v4) return null;
    const [p0 = 0, p1 = 0, p2 = 0, p3 = 0] = v4;
    s = `${s.slice(0, -tailV4[1].length)}${((p0 << 8) | p1).toString(16)}:${((p2 << 8) | p3).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (h: string) => (h === "" ? [] : h.split(":"));
  const head = toGroups(halves[0] ?? "");
  const tail = halves.length === 2 ? toGroups(halves[1] ?? "") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = [...head, ...Array(Math.max(missing, 0)).fill("0"), ...tail];
  const nums = groups.map((g) =>
    /^[0-9a-f]{1,4}$/i.test(g) ? Number.parseInt(g, 16) : Number.NaN,
  );
  return nums.length === 8 && nums.every((n) => !Number.isNaN(n)) ? nums : null;
}

/** 169.254/16 (link-local e metadados), 0/8 ("esta rede") e os metadados de BLOCKED_V4. */
const isBlockedV4 = (v4: number[]) =>
  (v4[0] === 169 && v4[1] === 254) || v4[0] === 0 || BLOCKED_V4.has(v4.join("."));

/**
 * Modo estrito, IPv4: 10/8, 172.16/12, 192.168/16, 127/8, CGNAT 100.64/10, testes de
 * desempenho 198.18/15, multicast 224/4, reservado 240/4 e broadcast 255.255.255.255.
 */
const isPrivateV4 = (v4: number[]) =>
  v4[0] === 10 ||
  (v4[0] === 100 && (v4[1] ?? 0) >= 64 && (v4[1] ?? 0) <= 127) ||
  (v4[0] === 198 && (v4[1] ?? 0) >= 18 && (v4[1] ?? 0) <= 19) ||
  (v4[0] ?? 0) >= 224 ||
  v4[0] === 127 ||
  (v4[0] === 172 && (v4[1] ?? 0) >= 16 && (v4[1] ?? 0) <= 31) ||
  (v4[0] === 192 && v4[1] === 168);

/** Modo estrito: `localhost`, `*.localhost` e `*.internal` (nomes que só existem na rede interna). */
const isInternalName = (host: string) =>
  host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal");

/** Privado/loopback (v4, v6 `::1`, `fc00::/7` e IPv4 embutido em IPv6). Só vale no modo estrito. */
function isPrivateAddress(address: string): boolean {
  const a = normalizeHost(address);
  const v4 = parseV4(a);
  if (v4) return isPrivateV4(v4);
  const g = parseV6(a);
  if (!g) return false;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 1
  ) {
    return true; // ::1
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)
  const embedded = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  const zeros5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (zeros5 && (g5 === 0xffff || g5 === 0) && isPrivateV4(embedded)) return true;
  return g0 === 0x64 && g1 === 0xff9b && isPrivateV4(embedded); // NAT64
}

/** Endereço bloqueado conforme o modo: o padrão libera rede privada, o estrito não. */
const isBlockedFor = (address: string, allowPrivate: boolean, allow: ReadonlySet<string> = NONE) =>
  !allow.has(normalizeHost(address)) &&
  (isBlockedAddress(address) || (!allowPrivate && isPrivateAddress(address)));

const NONE: ReadonlySet<string> = new Set();

/**
 * Liberação de endereços SÓ para testes (o servidor HTTP local do teste). Recusada na criação
 * fora de `NODE_ENV=test`/Vitest, para nunca valer em produção.
 */
function testAllowSet(addresses: string[] | undefined): ReadonlySet<string> {
  if (!addresses || addresses.length === 0) return NONE;
  if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
    throw new Error("testOnlyAllowAddresses só pode ser usado em teste");
  }
  return new Set(addresses.map(normalizeHost));
}

export type GuardOptions = {
  lookup?: LookupAll;
  allowPrivate?: boolean;
  /** Só testes: endereços liberados mesmo no modo estrito. Lança fora de teste. */
  testOnlyAllowAddresses?: string[];
};

/** Nome de host bloqueado conforme o modo. */
const isBlockedName = (host: string, allowPrivate: boolean) =>
  BLOCKED_NAMES.has(host) || (!allowPrivate && isInternalName(host));

/**
 * Link-local (v4/v6), 0.0.0.0/8, `::` (não especificado), metadados de nuvem (AWS IPv6,
 * Alibaba, Oracle) e formas IPv4 mapeadas/compatíveis/NAT64. Privado e loopback passam.
 */
export function isBlockedAddress(address: string): boolean {
  const a = normalizeHost(address);
  const v4 = parseV4(a);
  if (v4) return isBlockedV4(v4);
  const g = parseV6(a);
  if (!g) return false;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  if (g.every((n) => n === 0)) return true; // ::
  const zeros5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (zeros5 && g5 === 0 && g6 === 0 && g7 === 1) return false; // ::1 (loopback)
  const embedded = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  if (zeros5 && (g5 === 0xffff || g5 === 0) && isBlockedV4(embedded)) return true; // ::ffff:a.b.c.d e ::a.b.c.d
  if (g0 === 0x64 && g1 === 0xff9b && isBlockedV4(embedded)) return true; // NAT64
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10
  // fd00:ec2::254 (metadados da AWS em IPv6)
  return g0 === 0xfd00 && g1 === 0xec2 && !g2 && !g3 && !g4 && !g5 && !g6 && g7 === 0x254;
}

/**
 * Lança `UnsafeBaseUrlError` se o host do URL for nome de metadados ou resolver para endereço
 * bloqueado. Com `allowUnresolved`, falha de DNS não bloqueia (validação no cadastro: a
 * checagem se repete antes de cada envio da chave).
 */
export async function assertSafeBaseUrl(
  url: string,
  opts: { lookup?: LookupAll; allowUnresolved?: boolean; allowPrivate?: boolean } = {},
): Promise<void> {
  return checkUrl(url, opts, NONE);
}

async function checkUrl(
  url: string,
  opts: { lookup?: LookupAll; allowUnresolved?: boolean; allowPrivate?: boolean },
  allow: ReadonlySet<string>,
): Promise<void> {
  const allowPrivate = opts.allowPrivate ?? true;
  let host: string;
  try {
    host = normalizeHost(new URL(url).hostname);
  } catch {
    throw new UnsafeBaseUrlError();
  }
  if (isBlockedName(host, allowPrivate)) throw new UnsafeBaseUrlError();
  if (isIP(host)) {
    if (isBlockedFor(host, allowPrivate, allow)) throw new UnsafeBaseUrlError();
    return;
  }
  let addresses: { address: string }[];
  try {
    addresses = await (opts.lookup ?? defaultLookup)(host);
  } catch (err) {
    if (opts.allowUnresolved) return;
    throw err;
  }
  if (addresses.some((a) => isBlockedFor(a.address, allowPrivate, allow))) {
    throw new UnsafeBaseUrlError();
  }
}

/** `lookup` do `net.connect`: resolve, recusa se algum endereço for bloqueado, devolve só os conferidos. */
function guardedLookup(
  lookup: LookupAll,
  allowPrivate: boolean,
  allow: ReadonlySet<string>,
): LookupFunction {
  return (hostname, options, callback) => {
    const cb = callback as (err: Error | null, address: unknown, family?: number) => void;
    const host = normalizeHost(hostname);
    if (isBlockedName(host, allowPrivate)) return cb(new UnsafeBaseUrlError(), "");
    lookup(host).then(
      (found) => {
        const addresses = found.map((a) => ({ address: a.address, family: isIP(a.address) }));
        if (addresses.length === 0) return cb(new Error("ENOTFOUND"), "");
        if (addresses.some((a) => a.family === 0 || isBlockedFor(a.address, allowPrivate, allow))) {
          return cb(new UnsafeBaseUrlError(), "");
        }
        const first = addresses[0] as { address: string; family: number };
        if (options.all) return cb(null, addresses);
        return cb(null, first.address, first.family);
      },
      (err: unknown) => cb(err instanceof Error ? err : new Error(String(err)), ""),
    );
  };
}

/**
 * Dispatcher do undici que só conecta em endereços conferidos: IP literal e nome de metadados
 * são checados aqui (o `net.connect` não chama `lookup` para IP literal); nomes passam pelo
 * `guardedLookup` na própria conexão, sem segunda resolução.
 */
export function createGuardedDispatcher(opts: GuardOptions = {}): Dispatcher {
  return dispatcherFor(opts, testAllowSet(opts.testOnlyAllowAddresses));
}

function dispatcherFor(opts: GuardOptions, allow: ReadonlySet<string>): Dispatcher {
  const allowPrivate = opts.allowPrivate ?? true;
  const base = buildConnector({
    lookup: guardedLookup(opts.lookup ?? defaultLookup, allowPrivate, allow),
  });
  return new Agent({
    connect: (options, callback) => {
      const host = normalizeHost(options.hostname);
      if (
        isBlockedName(host, allowPrivate) ||
        (isIP(host) !== 0 && isBlockedFor(host, allowPrivate, allow))
      ) {
        return callback(new UnsafeBaseUrlError(), null);
      }
      return base(options, callback);
    },
  });
}

function findUnsafe(err: unknown): UnsafeBaseUrlError | null {
  for (let e: unknown = err, i = 0; e && i < 5; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof UnsafeBaseUrlError) return e;
  }
  return null;
}

/**
 * `fetch` para tudo que leva a chave (listagem e provedores do AI SDK): pré-checa o host,
 * conecta pelo dispatcher protegido e nunca segue redirecionamento. Com `allowPrivate: false`
 * (modo estrito, para URLs do dono como páginas de FAQ e conectores) recusa também rede
 * privada, loopback, `fc00::/7` e `localhost`.
 *
 * Aceita um `Request` como entrada: método, cabeçalhos, corpo e `signal` dele são repassados
 * (o `init`, se vier, sobrepõe campo a campo, como no `fetch` padrão).
 *
 * TODO(Task 7): limitar o tamanho das respostas também aqui sem quebrar o streaming do chat;
 * por enquanto só as listagens (`getJson`) e os conectores (Plano 6) têm limite.
 */
export function createGuardedFetch(opts: GuardOptions = {}): typeof fetch {
  const allow = testAllowSet(opts.testOnlyAllowAddresses);
  const dispatcher = dispatcherFor(opts, allow);
  const check = {
    ...(opts.lookup ? { lookup: opts.lookup } : {}),
    ...(opts.allowPrivate === undefined ? {} : { allowPrivate: opts.allowPrivate }),
  };
  const guarded = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    await checkUrl(url, check, allow);
    const fromRequest =
      typeof input === "string" || input instanceof URL ? {} : await requestInit(input);
    const merged = { ...fromRequest, ...(init ?? {}) } as RequestInit;
    try {
      return await undiciFetch(url, {
        ...(merged as Parameters<typeof undiciFetch>[1]),
        // `manual` só para quem segue o redirecionamento por conta própria (cada salto volta
        // por este fetch e é conferido de novo); o padrão continua recusando.
        redirect: merged.redirect === "manual" ? "manual" : "error",
        dispatcher,
      });
    } catch (err) {
      throw findUnsafe(err) ?? err;
    }
  };
  return guarded as unknown as typeof fetch;
}

/**
 * Campos de um `Request` como `RequestInit` do undici do pacote (que não aceita o `Request` do
 * Node direto: são classes diferentes). O corpo é lido inteiro: as requisições protegidas são
 * pequenas (chamadas de API, não uploads).
 */
async function requestInit(req: Request): Promise<RequestInit> {
  const body = req.body ? await req.arrayBuffer() : undefined;
  return {
    method: req.method,
    headers: [...req.headers],
    ...(body ? { body } : {}),
    signal: req.signal,
    redirect: req.redirect,
  };
}

export const guardedFetch: typeof fetch = createGuardedFetch();
