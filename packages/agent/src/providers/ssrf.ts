import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Proteção mínima do `baseUrl` (definido só pelo dono autenticado): bloqueia link-local e os
 * endereços de metadados de nuvem. Rede privada e loopback continuam PERMITIDOS (Ollama na
 * rede do Docker e no Mac em dev).
 *
 * Limitação conhecida: a checagem resolve o DNS antes do `fetch`, que resolve de novo; o
 * travamento do IP (contra DNS rebinding) fica para a proteção SSRF compartilhada do Plano 6.
 */

export class UnsafeBaseUrlError extends Error {
  override name = "UnsafeBaseUrlError";
  constructor() {
    super("base_url_not_allowed");
  }
}

export type LookupAll = (host: string) => Promise<{ address: string }[]>;

const defaultLookup: LookupAll = (host) => dnsLookup(host, { all: true, verbatim: true });

const BLOCKED_NAMES = new Set(["metadata.google.internal", "metadata"]);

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

const isLinkLocalV4 = (v4: number[]) => v4[0] === 169 && v4[1] === 254;

/** Link-local (v4/v6), metadados da AWS em IPv6 e formas IPv4 mapeadas/compatíveis/NAT64. */
export function isBlockedAddress(address: string): boolean {
  const a = address.toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = parseV4(a);
  if (v4) return isLinkLocalV4(v4);
  const g = parseV6(a);
  if (!g) return false;
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const embedded = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  const zeros5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (zeros5 && (g5 === 0xffff || g5 === 0) && isLinkLocalV4(embedded)) return true; // ::ffff:a.b.c.d e ::a.b.c.d
  if (g0 === 0x64 && g1 === 0xff9b && isLinkLocalV4(embedded)) return true; // NAT64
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
  opts: { lookup?: LookupAll; allowUnresolved?: boolean } = {},
): Promise<void> {
  let host: string;
  try {
    host = new URL(url).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
  } catch {
    throw new UnsafeBaseUrlError();
  }
  if (BLOCKED_NAMES.has(host)) throw new UnsafeBaseUrlError();
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new UnsafeBaseUrlError();
    return;
  }
  let addresses: { address: string }[];
  try {
    addresses = await (opts.lookup ?? defaultLookup)(host);
  } catch (err) {
    if (opts.allowUnresolved) return;
    throw err;
  }
  if (addresses.some((a) => isBlockedAddress(a.address))) throw new UnsafeBaseUrlError();
}
