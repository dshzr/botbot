import { createReadStream } from "node:fs";
import { createGunzip } from "node:zlib";

/**
 * Inspeção de um tarball do npm (`.tgz`) ANTES de extrair: lê os cabeçalhos tar no próprio Node
 * (sem depender do formato de `tar -tv`, que muda entre o bsdtar do macOS e o GNU tar da VPS) e
 * recusa o que poderia escrever ou apontar para fora da pasta de destino.
 *
 * Aceita só arquivos comuns e pastas, com caminho relativo e sem segmento `..`. Recusa symlink,
 * hardlink, dispositivo, FIFO, caminho absoluto, `\`, letra de unidade, bits setuid/setgid,
 * cabeçalho com checksum errado e qualquer coisa depois do fim do arquivo. Pacotes npm publicados
 * não usam links (o próprio npm descarta links ao extrair), então recusar de vez não quebra nada.
 *
 * O pax `x` é honrado como o node-tar faz (`size`, `path`, `linkpath`), para que este inspetor e
 * quem extrai vejam as mesmas entradas. Recusa ainda: pax global com `path`/`size`, chaves
 * `GNU.sparse.*`, números com qualquer coisa além de dígitos, `L` junto de `path` do pax, auxiliar
 * repetido ou sem entrada depois, e `K` (link longo). É só a recusa antecipada: quem extrai é o
 * `npm install`, e a árvore instalada é varrida depois (`scanInstalledTree`).
 */

export type TarLimits = {
  /** Soma dos tamanhos das entradas (contra "bomba" de gzip). */
  maxUnpackedBytes: number;
  /** Número máximo de entradas. */
  maxEntries: number;
};

export const DEFAULT_TAR_LIMITS: TarLimits = {
  maxUnpackedBytes: 1024 ** 3,
  maxEntries: 100_000,
};

/** Motivo curto da recusa (só para teste e log interno; nunca leva o nome da entrada). */
export type TarRejection =
  | "caminho_inseguro"
  | "tipo_proibido"
  | "permissao_proibida"
  | "cabecalho_invalido"
  | "grande_demais"
  | "lixo_no_fim"
  | "ilegivel";

export class TarRejected extends Error {
  override name = "TarRejected";
  readonly reason: TarRejection;
  constructor(reason: TarRejection) {
    super(`tarball recusado: ${reason}`);
    this.reason = reason;
  }
}

const BLOCK = 512;
/** Arquivo comum (`0`, NUL e o antigo `7`) e pasta (`5`). */
const FILE_TYPES = new Set(["0", "\0", "7"]);
const DIR_TYPE = "5";
/** Cabeçalhos que só descrevem a próxima entrada (pax e nome longo do GNU). */
const PAX_NEXT = "x";
const PAX_GLOBAL = "g";
const GNU_LONGNAME = "L";
/** Teto dos cabeçalhos auxiliares (pax/nome longo) lidos para a memória. */
const MAX_META_BYTES = 1024 * 1024;

/** Caminho de entrada seguro: relativo, sem `..`, sem `\`, sem NUL e sem letra de unidade. */
export function safeEntryPath(name: string): boolean {
  if (!name || name.startsWith("/") || name.includes("\\") || name.includes("\0")) return false;
  if (/^[A-Za-z]:/.test(name)) return false;
  return !name.split("/").some((seg) => seg === "..");
}

/** Número octal de um campo do cabeçalho; base-256 (bit alto) ou lixo → `null`. */
function octal(field: Buffer): number | null {
  if ((field[0] ?? 0) & 0x80) return null;
  const text = field.toString("latin1").split("\0")[0]?.trim() ?? "";
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) return null;
  return Number.parseInt(text, 8);
}

const cstring = (field: Buffer) => field.toString("utf8").split("\0")[0] ?? "";

/** Número decimal estrito (só dígitos, até `max`); qualquer outra coisa → `null`. */
function decimal(text: string, max = Number.MAX_SAFE_INTEGER): number | null {
  if (!/^[0-9]{1,16}$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n <= max ? n : null;
}

/** Registros de um cabeçalho pax (`"<tam> <chave>=<valor>\n"`); chave repetida é recusada. */
function paxFields(data: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space < 0) throw new TarRejected("cabecalho_invalido");
    const len = decimal(data.subarray(pos, space).toString("latin1"), data.length - pos);
    if (len === null || len <= space - pos + 1) throw new TarRejected("cabecalho_invalido");
    const record = data.subarray(space + 1, pos + len).toString("utf8");
    const eq = record.indexOf("=");
    if (eq <= 0 || !record.endsWith("\n")) throw new TarRejected("cabecalho_invalido");
    const key = record.slice(0, eq);
    if (out.has(key)) throw new TarRejected("cabecalho_invalido");
    out.set(key, record.slice(eq + 1, -1));
    pos += len;
  }
  return out;
}

/** Chave pax que muda o que é escrito de um jeito que este inspetor não confere. */
const forbiddenPaxKey = (key: string) => key === "linkpath" || key.startsWith("GNU.sparse.");

/** Leitor por blocos sobre o fluxo descompactado, sem acumular o corpo dos arquivos. */
class BlockReader {
  #buf: Buffer = Buffer.alloc(0);
  #it: AsyncIterator<Buffer>;
  #done = false;

  constructor(source: AsyncIterable<Buffer>) {
    this.#it = source[Symbol.asyncIterator]();
  }

  async #fill(n: number): Promise<boolean> {
    while (this.#buf.length < n && !this.#done) {
      const next = await this.#it.next();
      if (next.done) this.#done = true;
      else this.#buf = this.#buf.length ? Buffer.concat([this.#buf, next.value]) : next.value;
    }
    return this.#buf.length >= n;
  }

  /** Exatamente `n` bytes, ou `null` se o fluxo acabou antes. */
  async take(n: number): Promise<Buffer | null> {
    if (!(await this.#fill(n))) return null;
    const out = this.#buf.subarray(0, n);
    this.#buf = this.#buf.subarray(n);
    return out;
  }

  /** Pula `n` bytes; `false` se o fluxo acabou antes. */
  async skip(n: number): Promise<boolean> {
    let left = n;
    while (left > 0) {
      if (!this.#buf.length && !(await this.#fill(1))) return false;
      const step = Math.min(left, this.#buf.length);
      this.#buf = this.#buf.subarray(step);
      left -= step;
    }
    return true;
  }

  /** O que sobra é só zero (o preenchimento do fim do arquivo)? */
  async restIsZero(): Promise<boolean> {
    for (;;) {
      if (this.#buf.some((b) => b !== 0)) return false;
      this.#buf = Buffer.alloc(0);
      if (!(await this.#fill(1))) return true;
    }
  }
}

const padded = (size: number) => Math.ceil(size / BLOCK) * BLOCK;

/** Confere todas as entradas do `.tgz`; lança `TarRejected` na primeira coisa recusada. */
export async function inspectNpmTarball(
  file: string,
  limits: TarLimits = DEFAULT_TAR_LIMITS,
): Promise<void> {
  const gunzip = createGunzip();
  const source = createReadStream(file);
  source.on("error", (err) => gunzip.destroy(err));
  source.pipe(gunzip);
  const reader = new BlockReader(gunzip as AsyncIterable<Buffer>);
  let entries = 0;
  let unpacked = 0;
  /** O que o pax `x` / nome longo `L` pendente define para a próxima entrada. */
  let pending: { path?: string; size?: number; fromPax: boolean; fromLong: boolean } | null = null;
  try {
    for (;;) {
      const header = await reader.take(BLOCK);
      if (!header) throw new TarRejected("cabecalho_invalido");
      if (header.every((b) => b === 0)) {
        // Auxiliar sem entrada depois dele: outro leitor poderia aplicá-lo a algo diferente.
        if (pending) throw new TarRejected("cabecalho_invalido");
        // Fim do arquivo: depois dele só pode haver zeros (nada escondido para outro leitor).
        if (!(await reader.restIsZero())) throw new TarRejected("lixo_no_fim");
        return;
      }
      if (++entries > limits.maxEntries) throw new TarRejected("grande_demais");

      const declared = octal(header.subarray(148, 156));
      let sum = 0;
      for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
      if (declared === null || declared !== sum) throw new TarRejected("cabecalho_invalido");

      const ustarSize = octal(header.subarray(124, 136));
      const mode = octal(header.subarray(100, 108));
      if (ustarSize === null || mode === null) throw new TarRejected("cabecalho_invalido");
      const type = String.fromCharCode(header[156] ?? 0);

      if (type === PAX_NEXT || type === PAX_GLOBAL || type === GNU_LONGNAME) {
        if (ustarSize > MAX_META_BYTES) throw new TarRejected("cabecalho_invalido");
        const data = await reader.take(ustarSize);
        if (!data || !(await reader.skip(padded(ustarSize) - ustarSize))) {
          throw new TarRejected("cabecalho_invalido");
        }
        if (type === GNU_LONGNAME) {
          // Um só nome longo por entrada, e nunca junto de um `path` do pax (cada leitor
          // escolhe um dos dois).
          if (pending?.fromLong || pending?.path !== undefined) {
            throw new TarRejected("cabecalho_invalido");
          }
          pending = { ...(pending ?? { fromPax: false }), path: cstring(data), fromLong: true };
          continue;
        }
        const fields = paxFields(data);
        for (const key of fields.keys()) {
          if (forbiddenPaxKey(key)) throw new TarRejected("tipo_proibido");
        }
        if (type === PAX_GLOBAL) {
          // Global vale para todas as entradas seguintes: caminho e tamanho nunca são aceitos.
          if (fields.has("path")) throw new TarRejected("caminho_inseguro");
          if (fields.has("size")) throw new TarRejected("cabecalho_invalido");
          continue;
        }
        if (pending?.fromPax) throw new TarRejected("cabecalho_invalido");
        const path = fields.get("path");
        const sizeText = fields.get("size");
        if (path !== undefined && pending?.fromLong) throw new TarRejected("cabecalho_invalido");
        let size: number | undefined;
        if (sizeText !== undefined) {
          const n = decimal(sizeText);
          if (n === null) throw new TarRejected("cabecalho_invalido");
          size = n;
        }
        pending = {
          ...(pending ?? { fromLong: false }),
          ...(path !== undefined ? { path } : {}),
          ...(size !== undefined ? { size } : {}),
          fromPax: true,
        };
        continue;
      }

      const isFile = FILE_TYPES.has(type);
      if (!isFile && type !== DIR_TYPE) throw new TarRejected("tipo_proibido");
      // O tamanho que vale é o do pax quando existe (é o que node-tar e bsdtar usam para achar
      // o próximo cabeçalho); ler só o do ustar deixaria esconder uma entrada no corpo de outra.
      const size = pending?.size ?? ustarSize;
      if (!isFile && size !== 0) throw new TarRejected("cabecalho_invalido");
      if (mode & 0o7000) throw new TarRejected("permissao_proibida");

      let name = pending?.path ?? null;
      pending = null;
      if (name === null) {
        name = cstring(header.subarray(0, 100));
        const magic = header.subarray(257, 263).toString("latin1");
        const prefix = magic === "ustar\0" ? cstring(header.subarray(345, 500)) : "";
        if (prefix) name = `${prefix}/${name}`;
      }
      if (!safeEntryPath(name)) throw new TarRejected("caminho_inseguro");

      unpacked += size;
      if (unpacked > limits.maxUnpackedBytes) throw new TarRejected("grande_demais");
      if (!(await reader.skip(padded(size)))) throw new TarRejected("cabecalho_invalido");
    }
  } catch (err) {
    if (err instanceof TarRejected) throw err;
    throw new TarRejected("ilegivel");
  } finally {
    source.destroy();
    gunzip.destroy();
  }
}
