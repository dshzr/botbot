import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readlinkSync, statSync } from "node:fs";
import {
  chmod,
  link as link_,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { bundledCliVersion, managedBin } from "@botbot/agent";
import { eq, memberships } from "@botbot/db";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CliUpdateError,
  type CliUpdater,
  createCliUpdater,
  scanInstalledTree,
  versionMatches,
} from "../src/services/cli-updates.ts";
import { inspectNpmTarball, safeEntryPath, TarRejected } from "../src/services/tar-inspect.ts";
import { useOwner, useTestServer } from "./helpers.ts";

const run = promisify(execFile);

// ---------------------------------------------------------------------------------------------
// Registro npm falso (local): metadados `/<pacote>/latest` e tarballs feitos no próprio teste.
// Nada vai ao npm de verdade; os "CLIs" são scripts Node que só respondem `--version`.
// ---------------------------------------------------------------------------------------------

type Behavior = "ok" | "mudo" | "errada";
type Published = { version: string; tgz: Buffer; integrity: string; tarballUrl?: string };

let work = "";
let registry: Server;
let registryUrl = "";
const published = new Map<string, Published>();
const hits = { metadata: 0, tarball: 0 };
let gate: Promise<void> | null = null;
let registryDown = false;

const sri = (buf: Buffer) => `sha512-${createHash("sha512").update(buf).digest("base64")}`;

/** Tarball de um pacote falso no formato do npm (`package/…`). */
async function fakeTarball(
  pkg: string,
  bin: string,
  version: string,
  behavior: Behavior = "ok",
): Promise<Buffer> {
  const dir = await mkdtemp(join(work, "pkg-"));
  const root = join(dir, "package");
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: pkg, version, bin: { [bin]: `bin/${bin}.js` } }),
  );
  const answer =
    behavior === "ok"
      ? `console.log("${bin}-cli ${version}")`
      : behavior === "errada"
        ? `console.log("${bin}-cli 0.0.1")`
        : "process.exit(3)";
  const script = `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === "--version") { ${answer}; process.exit(0); }
if (a[0] === "login" && a[1] === "status") { console.log("Not logged in"); process.exit(1); }
process.exit(2);
`;
  await writeFile(join(root, "bin", `${bin}.js`), script);
  await chmod(join(root, "bin", `${bin}.js`), 0o755);
  const out = join(dir, "pacote.tgz");
  await run("tar", ["-czf", out, "-C", dir, "package"], {
    env: { PATH: process.env.PATH ?? "", COPYFILE_DISABLE: "1" },
  });
  const buf = await readFile(out);
  await rm(dir, { recursive: true, force: true });
  return buf;
}

async function publish(
  cli: "claude" | "codex",
  version: string,
  opts: { behavior?: Behavior; integrity?: string; tarballUrl?: string } = {},
) {
  const pkg = cli === "codex" ? "@openai/codex" : "@anthropic-ai/claude-code";
  const tgz = await fakeTarball(pkg, cli, version, opts.behavior);
  published.set(pkg, {
    version,
    tgz,
    integrity: opts.integrity ?? sri(tgz),
    ...(opts.tarballUrl ? { tarballUrl: opts.tarballUrl } : {}),
  });
}

/** Entrada de tarball montada à mão (o `tar` do sistema não grava `..`, `/` inicial etc.). */
type RawEntry = {
  name: string;
  type?: string;
  body?: string;
  linkname?: string;
  mode?: number;
  /** Corrompe o checksum do cabeçalho. */
  badChecksum?: boolean;
  /** Corpo em bytes (no lugar de `body`). */
  bodyBuf?: Buffer;
  /** Tamanho gravado no ustar, quando diferente do corpo (para enganar quem lê só o ustar). */
  size?: number;
  /** Bloco(s) crus, sem cabeçalho nem preenchimento. */
  raw?: Buffer;
};

/** Um cabeçalho ustar de 512 bytes, com checksum certo (salvo `badChecksum`). */
function headerBlock(e: RawEntry, size: number): Buffer {
  const field = (h: Buffer, off: number, len: number, value: string) => {
    h.write(value.slice(0, len), off, len, "utf8");
  };
  const octal = (n: number, len: number) => `${n.toString(8).padStart(len - 1, "0")}\0`;
  const type = e.type ?? "0";
  const h = Buffer.alloc(512);
  field(h, 0, 100, e.name);
  field(h, 100, 8, octal(e.mode ?? (type === "5" ? 0o755 : 0o644), 8));
  field(h, 108, 8, octal(0, 8));
  field(h, 116, 8, octal(0, 8));
  field(h, 124, 12, octal(size, 12));
  field(h, 136, 12, octal(0, 12));
  field(h, 148, 8, "        ");
  field(h, 156, 1, type);
  field(h, 157, 100, e.linkname ?? "");
  field(h, 257, 6, "ustar\0");
  field(h, 263, 2, "00");
  let sum = 0;
  for (const b of h) sum += b;
  field(h, 148, 8, `${(sum + (e.badChecksum ? 1 : 0)).toString(8).padStart(6, "0")}\0 `);
  return h;
}

/** Tarball ustar + gzip com as entradas exatamente como pedidas. */
function rawTarball(entries: RawEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    if (e.raw) {
      blocks.push(e.raw);
      continue;
    }
    const body = e.bodyBuf ?? Buffer.from(e.body ?? "");
    const type = e.type ?? "0";
    const hasBody = type === "0" || type === "x" || type === "g" || type === "L";
    blocks.push(headerBlock(e, e.size ?? (hasBody ? body.length : 0)));
    if (hasBody && body.length > 0) {
      blocks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

/**
 * PoC do QA (ciclo 2): pax `x` com `size=0` e, depois, `package/ok.txt` com 512 bytes no ustar
 * cujo corpo é um cabeçalho de symlink. Quem honra o pax (node-tar, bsdtar) vê o symlink.
 */
function paxSizeZeroPoc(target: string): RawEntry[] {
  return [
    { name: "PaxHeader/ok.txt", type: "x", body: pax("size", "0") },
    {
      name: "package/ok.txt",
      bodyBuf: headerBlock({ name: "package/evil_link", type: "2", linkname: target }, 0),
    },
  ];
}

/**
 * Variante: pax `size=512` com 0 no ustar. Quem lê só o ustar vê `package/pad` (512 bytes) e pula
 * o bloco seguinte; quem honra o pax lê `pad` como corpo e vê o symlink no bloco seguinte.
 */
function paxSizeBiggerPoc(target: string): RawEntry[] {
  return [
    { name: "PaxHeader/a.txt", type: "x", body: pax("size", "512") },
    { name: "package/a.txt", size: 0 },
    { raw: headerBlock({ name: "package/pad" }, 512), name: "" },
    { raw: headerBlock({ name: "package/evil_link", type: "2", linkname: target }, 0), name: "" },
  ];
}

/** Registro pax `"<tam> <chave>=<valor>\n"` (o tamanho conta a si mesmo). */
function pax(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  let len = rest.length + 1;
  while (`${len}${rest}`.length !== len) len++;
  return `${len}${rest}`;
}

/** Entradas de um pacote codex válido (`--version` responde certo), para somar a entrada ruim. */
function goodEntries(version: string): RawEntry[] {
  return [
    { name: "package/", type: "5" },
    {
      name: "package/package.json",
      body: JSON.stringify({
        name: "@openai/codex",
        version,
        bin: { codex: "bin/codex.js" },
      }),
    },
    { name: "package/bin/", type: "5" },
    {
      name: "package/bin/codex.js",
      mode: 0o755,
      body: `#!/usr/bin/env node\nconsole.log("codex-cli ${version}");\n`,
    },
  ];
}

function publishRaw(pkg: string, version: string, tgz: Buffer) {
  published.set(pkg, { version, tgz, integrity: sri(tgz) });
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "botbot-cli-updates-"));
  registry = createServer(async (req, res) => {
    if (registryDown) {
      res.writeHead(503).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://x");
    const meta = /^\/(@[^/]+\/[^/]+)\/latest$/.exec(url.pathname);
    if (meta?.[1]) {
      hits.metadata++;
      const p = published.get(meta[1]);
      if (!p) return void res.writeHead(404).end();
      const file = `${meta[1].replace("/", "__")}-${p.version}.tgz`;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          name: meta[1],
          version: p.version,
          dist: { tarball: p.tarballUrl ?? `${registryUrl}/-/${file}`, integrity: p.integrity },
        }),
      );
      return;
    }
    const tar = /^\/-\/(.+)-([^-]+)\.tgz$/.exec(url.pathname);
    if (tar?.[1]) {
      hits.tarball++;
      const p = published.get(tar[1].replace("__", "/"));
      if (!p) return void res.writeHead(404).end();
      if (gate) await gate;
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(p.tgz);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => registry.listen(0, "127.0.0.1", r));
  registryUrl = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => registry.close(() => r()));
  if (work) await rm(work, { recursive: true, force: true });
});

beforeEach(() => {
  published.clear();
  hits.metadata = 0;
  hits.tarball = 0;
  gate = null;
  registryDown = false;
});

const binDir = (dataDir: string, cli: string) => join(dataDir, "bin", cli);
const link = (dataDir: string, cli: string, name: string) => {
  try {
    return readlinkSync(join(binDir(dataDir, cli), name));
  } catch {
    return null;
  }
};
const versionsOnDisk = (dataDir: string, cli: string) =>
  existsSync(binDir(dataDir, cli))
    ? readdirSync(binDir(dataDir, cli))
        .filter((n) => /^\d/.test(n))
        .sort()
    : [];
const leftovers = (dataDir: string, cli: string) =>
  existsSync(binDir(dataDir, cli))
    ? readdirSync(binDir(dataDir, cli)).filter((n) => n.startsWith("."))
    : [];

/** Caminhos com esse nome em qualquer lugar debaixo de `root`. */
function namedAnywhere(root: string, name: string): string[] {
  return (readdirSync(root, { recursive: true }) as string[]).filter(
    (p) => p === name || p.endsWith(`/${name}`),
  );
}

/** Symlinks debaixo de `root` cujo destino real sai de `root` (ou está quebrado). */
async function escapingLinks(root: string): Promise<string[]> {
  const realRoot = await realpath(root);
  const out: string[] = [];
  for (const rel of readdirSync(root, { recursive: true }) as string[]) {
    const p = join(root, rel);
    if (!lstatSync(p).isSymbolicLink()) continue;
    const real = await realpath(p).catch(() => null);
    if (!real || !(real === realRoot || real.startsWith(`${realRoot}/`))) out.push(rel);
  }
  return out;
}

async function runManaged(dataDir: string, cli: "claude" | "codex") {
  const bin = managedBin(dataDir, cli);
  if (!bin) return null;
  const { stdout } = await run(bin, ["--version"], { env: { PATH: process.env.PATH ?? "" } });
  return stdout.trim();
}

async function freshUpdater(extra: Partial<Parameters<typeof createCliUpdater>[0]> = {}) {
  const dataDir = await mkdtemp(join(work, "data-"));
  const updater = createCliUpdater({ dataDir, registryUrl, ...extra });
  return { dataDir, updater };
}

async function expectCode(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(CliUpdateError);
  expect((err as CliUpdateError).code).toBe(code);
}

describe("inspeção do tarball (antes de extrair)", () => {
  async function verdict(entries: RawEntry[], trailing?: Buffer) {
    const dir = await mkdtemp(join(work, "insp-"));
    const file = join(dir, "t.tgz");
    let tgz = rawTarball(entries);
    if (trailing) tgz = gzipSync(Buffer.concat([gunzipSync(tgz), trailing]));
    await writeFile(file, tgz);
    const out = await inspectNpmTarball(file).then(
      () => "ok",
      (e: unknown) => (e instanceof TarRejected ? e.reason : "outro"),
    );
    await rm(dir, { recursive: true, force: true });
    return out;
  }
  const good = goodEntries("1.0.0");

  it("pacote comum passa; caminho e tipo ruins são recusados", async () => {
    expect(await verdict(good)).toBe("ok");
    expect(await verdict([...good, { name: "package/a/../../../x", body: "x" }])).toBe(
      "caminho_inseguro",
    );
    expect(await verdict([...good, { name: "/etc/x", body: "x" }])).toBe("caminho_inseguro");
    expect(await verdict([...good, { name: "package\\..\\x", body: "x" }])).toBe(
      "caminho_inseguro",
    );
    expect(await verdict([...good, { name: "C:/x", body: "x" }])).toBe("caminho_inseguro");
    expect(await verdict([...good, { name: "package/l", type: "2", linkname: "bin" }])).toBe(
      "tipo_proibido",
    );
    expect(await verdict([...good, { name: "package/h", type: "1", linkname: "x" }])).toBe(
      "tipo_proibido",
    );
    expect(await verdict([...good, { name: "package/fifo", type: "6" }])).toBe("tipo_proibido");
    expect(await verdict([...good, { name: "package/dev", type: "3" }])).toBe("tipo_proibido");
    expect(await verdict([...good, { name: "package/s", body: "x", mode: 0o4755 }])).toBe(
      "permissao_proibida",
    );
  });

  it("nome vindo do pax ou do nome longo do GNU também é conferido", async () => {
    const longOk = `package/${"d".repeat(150)}/arquivo.txt`;
    expect(
      await verdict([
        ...good,
        { name: "././@LongLink", type: "L", body: `${longOk}\0` },
        { name: "trocado", body: "x" },
      ]),
    ).toBe("ok");
    expect(
      await verdict([
        ...good,
        { name: "././@LongLink", type: "L", body: "../../fora\0" },
        { name: "package/inocente", body: "x" },
      ]),
    ).toBe("caminho_inseguro");
    expect(
      await verdict([
        ...good,
        { name: "PaxHeader", type: "x", body: pax("path", "../../fora") },
        { name: "package/inocente", body: "x" },
      ]),
    ).toBe("caminho_inseguro");
    expect(
      await verdict([
        ...good,
        { name: "PaxHeader", type: "x", body: pax("linkpath", "/etc/hosts") },
        { name: "package/inocente", body: "x" },
      ]),
    ).toBe("tipo_proibido");
    expect(await verdict([{ name: "PaxGlobal", type: "g", body: pax("path", "x") }, ...good])).toBe(
      "caminho_inseguro",
    );
  });

  it("PoC do QA: pax size=0 esconde um symlink no corpo → recusado", async () => {
    expect(await verdict([...good, ...paxSizeZeroPoc("/etc/hosts")])).toBe("tipo_proibido");
  });

  it("pax size maior que o do ustar esconde um symlink → recusado", async () => {
    expect(await verdict([...good, ...paxSizeBiggerPoc("/etc/hosts")])).toBe("tipo_proibido");
  });

  it("pax size honrado no teto de bytes e em pasta", async () => {
    const dir = await mkdtemp(join(work, "insp-"));
    const big = [
      ...good,
      { name: "PaxHeader/b", type: "x", body: pax("size", "1024") },
      { name: "package/b.txt", size: 0 },
      { raw: Buffer.alloc(1024, 0x61), name: "" },
    ];
    await writeFile(join(dir, "t.tgz"), rawTarball(big));
    expect(
      await inspectNpmTarball(join(dir, "t.tgz"), { maxUnpackedBytes: 600, maxEntries: 100 }).then(
        () => "ok",
        (e: TarRejected) => e.reason,
      ),
    ).toBe("grande_demais");
    await rm(dir, { recursive: true, force: true });
    expect(
      await verdict([
        ...good,
        { name: "PaxHeader/d", type: "x", body: pax("size", "512") },
        { name: "package/d/", type: "5" },
        { raw: Buffer.alloc(512), name: "" },
      ]),
    ).toBe("cabecalho_invalido");
  });

  it("pax estrito: número com lixo, chaves sparse, global com size e L junto com x", async () => {
    const inocente = { name: "package/inocente", body: "x" };
    for (const size of ["0x10", "1e3", "-1", " 5", "5 ", "", "99999999999999999999"]) {
      expect(
        await verdict([
          ...good,
          { name: "PaxHeader", type: "x", body: pax("size", size) },
          inocente,
        ]),
        `size=${JSON.stringify(size)}`,
      ).toBe("cabecalho_invalido");
    }
    // Tamanho do registro com sufixo não numérico (o parseInt antigo aceitava "16abc").
    const rec = pax("path", "package/ok");
    const badLen = rec.replace(/^(\d+) /, "$1abc ");
    expect(await verdict([...good, { name: "PaxHeader", type: "x", body: badLen }, inocente])).toBe(
      "cabecalho_invalido",
    );
    expect(
      await verdict([
        ...good,
        { name: "PaxHeader", type: "x", body: pax("GNU.sparse.map", "0,0") },
        inocente,
      ]),
    ).toBe("tipo_proibido");
    expect(await verdict([{ name: "PaxGlobal", type: "g", body: pax("size", "0") }, ...good])).toBe(
      "cabecalho_invalido",
    );
    expect(
      await verdict([
        ...good,
        { name: "././@LongLink", type: "L", body: "package/um\0" },
        { name: "PaxHeader", type: "x", body: pax("path", "package/outro") },
        inocente,
      ]),
    ).toBe("cabecalho_invalido");
    expect(
      await verdict([
        ...good,
        { name: "PaxHeader", type: "x", body: pax("path", "package/outro") },
        { name: "././@LongLink", type: "L", body: "package/um\0" },
        inocente,
      ]),
    ).toBe("cabecalho_invalido");
    expect(
      await verdict([
        ...good,
        { name: "PaxHeader", type: "x", body: pax("path", "package/a") },
        { name: "PaxHeader", type: "x", body: pax("path", "package/b") },
        inocente,
      ]),
    ).toBe("cabecalho_invalido");
    expect(
      await verdict([...good, { name: "././@LongLink", type: "K", body: "x\0" }, inocente]),
    ).toBe("tipo_proibido");
    // Cabeçalho auxiliar sem entrada depois (fim do arquivo) também é recusado.
    expect(
      await verdict([...good, { name: "PaxHeader", type: "x", body: pax("path", "package/z") }]),
    ).toBe("cabecalho_invalido");
    // pax comum (mtime, path seguro) continua passando.
    expect(
      await verdict([
        ...good,
        {
          name: "PaxHeader",
          type: "x",
          body: pax("mtime", "1700000000.5") + pax("path", "package/longo.txt"),
        },
        inocente,
      ]),
    ).toBe("ok");
  });

  it("checksum errado, lixo depois do fim ou arquivo que não é gzip → recusado", async () => {
    expect(await verdict([...good, { name: "package/x", body: "x", badChecksum: true }])).toBe(
      "cabecalho_invalido",
    );
    expect(await verdict(good, Buffer.from("escondido"))).toBe("lixo_no_fim");
    const dir = await mkdtemp(join(work, "insp-"));
    await writeFile(join(dir, "t.tgz"), "não sou gzip");
    expect(
      await inspectNpmTarball(join(dir, "t.tgz")).then(
        () => "ok",
        (e: TarRejected) => e.reason,
      ),
    ).toBe("ilegivel");
    expect(
      await inspectNpmTarball(join(dir, "nao-existe.tgz")).then(
        () => "ok",
        (e: TarRejected) => e.reason,
      ),
    ).toBe("ilegivel");
    await rm(dir, { recursive: true, force: true });
  });

  it("limites de tamanho descompactado e de entradas", async () => {
    const dir = await mkdtemp(join(work, "insp-"));
    await writeFile(join(dir, "t.tgz"), rawTarball(good));
    const reason = (limits: { maxUnpackedBytes: number; maxEntries: number }) =>
      inspectNpmTarball(join(dir, "t.tgz"), limits).then(
        () => "ok",
        (e: TarRejected) => e.reason,
      );
    expect(await reason({ maxUnpackedBytes: 10, maxEntries: 100 })).toBe("grande_demais");
    expect(await reason({ maxUnpackedBytes: 1e6, maxEntries: 2 })).toBe("grande_demais");
    expect(await reason({ maxUnpackedBytes: 1e6, maxEntries: 100 })).toBe("ok");
    await rm(dir, { recursive: true, force: true });
  });

  it("safeEntryPath", () => {
    for (const ok of ["package/a", "package/a..b", "package/.x", "a"])
      expect(safeEntryPath(ok), ok).toBe(true);
    for (const bad of ["", "/a", "../a", "a/../b", "a/..", "a\\b", "C:a", "a\0b"]) {
      expect(safeEntryPath(bad), bad).toBe(false);
    }
  });
});

// Cada atualização roda um `npm install` de verdade (sem dependências, registro falso): ~1 s.
describe("atualização dos CLIs (serviço)", { timeout: 30_000 }, () => {
  it("instala a versão nova, troca `current` e o executável responde", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("codex", "1.0.0");
    expect(await updater.update("codex")).toEqual({ installed: "1.0.0", changed: true });
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
    expect(lstatSync(join(binDir(dataDir, "codex"), "current")).isSymbolicLink()).toBe(true);
    expect(await runManaged(dataDir, "codex")).toBe("codex-cli 1.0.0");
    expect(leftovers(dataDir, "codex")).toEqual([]);

    // Mesma versão de novo: nada muda e o tarball não é baixado.
    const before = hits.tarball;
    expect(await updater.update("codex")).toEqual({ installed: "1.0.0", changed: false });
    expect(hits.tarball).toBe(before);
  });

  it("claude: mesma mecânica com o pacote da tabela", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("claude", "2.5.0");
    await updater.update("claude");
    expect(await runManaged(dataDir, "claude")).toBe("claude-cli 2.5.0");
  });

  it("integridade não confere → integridade_invalida, nada extraído e `current` mantido", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("codex", "1.0.0");
    await updater.update("codex");
    await publish("codex", "1.1.0", { integrity: sri(Buffer.from("outro conteúdo")) });
    await expectCode(updater.update("codex"), "integridade_invalida");
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
    expect(versionsOnDisk(dataDir, "codex")).toEqual(["1.0.0"]);
    expect(leftovers(dataDir, "codex")).toEqual([]);
    expect(await runManaged(dataDir, "codex")).toBe("codex-cli 1.0.0");

    // Só sha1 (sem sha512) também é recusado.
    await publish("codex", "1.1.0", { integrity: "sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
    await expectCode(updater.update("codex"), "integridade_invalida");
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
  });

  it("`--version` falha ou responde outra versão → versao_nao_responde, anterior continua", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("codex", "1.0.0");
    await updater.update("codex");

    await publish("codex", "1.1.0", { behavior: "mudo" });
    await expectCode(updater.update("codex"), "versao_nao_responde");
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
    expect(versionsOnDisk(dataDir, "codex")).toEqual(["1.0.0"]);

    await publish("codex", "1.2.0", { behavior: "errada" });
    await expectCode(updater.update("codex"), "versao_nao_responde");
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
    expect(versionsOnDisk(dataDir, "codex")).toEqual(["1.0.0"]);
    expect(link(dataDir, "codex", "previous")).toBeNull();
    expect(leftovers(dataDir, "codex")).toEqual([]);
    expect(await runManaged(dataDir, "codex")).toBe("codex-cli 1.0.0");
  });

  it("`--version` que trava passa do prazo → versao_nao_responde", async () => {
    const { dataDir, updater } = await freshUpdater({ versionTimeoutMs: 2000 });
    await publish("codex", "1.0.0");
    await updater.update("codex");
    const pkg = "@openai/codex";
    const tgz = await fakeTarball(pkg, "codex", "1.3.0", "ok");
    // Troca o script por um que nunca termina.
    const dir = await mkdtemp(join(work, "hang-"));
    await writeFile(join(dir, "pacote.tgz"), tgz);
    await run("tar", ["-xzf", join(dir, "pacote.tgz"), "-C", dir]);
    await writeFile(
      join(dir, "package", "bin", "codex.js"),
      "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n",
    );
    await chmod(join(dir, "package", "bin", "codex.js"), 0o755);
    await run("tar", ["-czf", join(dir, "novo.tgz"), "-C", dir, "package"], {
      env: { PATH: process.env.PATH ?? "", COPYFILE_DISABLE: "1" },
    });
    const hang = await readFile(join(dir, "novo.tgz"));
    published.set(pkg, { version: "1.3.0", tgz: hang, integrity: sri(hang) });
    const started = Date.now();
    await expectCode(updater.update("codex"), "versao_nao_responde");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
    expect(versionsOnDisk(dataDir, "codex")).toEqual(["1.0.0"]);
  });

  it("tarball com `..`, caminho absoluto, symlink ou hardlink → instalacao_falhou, nada fora da pasta", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("codex", "1.0.0");
    await updater.update("codex");
    const bait = join(work, `isca-${Date.now()}.txt`);
    await writeFile(bait, "isca intacta");
    await chmod(bait, 0o644);
    // x/package/../../../../../../ = a pasta `work` (dataDir/bin/codex/.tmp-*/x/package).
    const up = "../".repeat(6);
    const cases: [string, RawEntry[]][] = [
      ["dotdot", [{ name: `package/${up}escapou-dotdot.txt`, body: "fora" }]],
      ["dotdot-meio", [{ name: "package/bin/../../../escapou-meio.txt", body: "fora" }]],
      ["absoluto", [{ name: join(work, "escapou-absoluto.txt"), body: "fora" }]],
      ["symlink-abs", [{ name: "package/link_abs", type: "2", linkname: bait }]],
      ["symlink-rel", [{ name: "package/link_rel", type: "2", linkname: `${up}escapou-link` }]],
      // O executável do pacote é um link para a isca: chmod 755 nela, se passasse.
      ["symlink-bin", [{ name: "package/bin/codex-link", type: "2", linkname: bait }]],
      ["hardlink", [{ name: "package/hard", type: "1", linkname: bait }]],
      [
        "hardlink-interno",
        [{ name: "package/hard2", type: "1", linkname: "package/package.json" }],
      ],
    ];
    for (const [label, bad] of cases) {
      publishRaw("@openai/codex", "1.5.0", rawTarball([...goodEntries("1.5.0"), ...bad]));
      const err = await updater.update("codex").then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as CliUpdateError)?.code, label).toBe("instalacao_falhou");
      expect(link(dataDir, "codex", "current"), label).toBe("1.0.0");
      expect(versionsOnDisk(dataDir, "codex"), label).toEqual(["1.0.0"]);
      expect(leftovers(dataDir, "codex"), label).toEqual([]);
    }
    expect(await readFile(bait, "utf8")).toBe("isca intacta");
    expect(statSync(bait).mode & 0o777).toBe(0o644);
    for (const f of [
      "escapou-dotdot.txt",
      "escapou-meio.txt",
      "escapou-absoluto.txt",
      "escapou-link",
    ]) {
      expect(existsSync(join(work, f)), f).toBe(false);
    }
    expect(readdirSync(dataDir)).toEqual(["bin"]);
    expect(await runManaged(dataDir, "codex")).toBe("codex-cli 1.0.0");

    // O mesmo pacote sem a entrada ruim instala normalmente (o problema era só ela).
    publishRaw("@openai/codex", "1.5.0", rawTarball(goodEntries("1.5.0")));
    expect(await updater.update("codex")).toEqual({ installed: "1.5.0", changed: true });
  });

  it("executável nativo que aponta para fora do pacote → recusado, sem chmod nem execução", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("claude", "2.0.0");
    await updater.update("claude");
    // `file:` faz o npm criar node_modules/<pacote nativo> como symlink para uma pasta de fora.
    const native = `@anthropic-ai/claude-code-${process.platform}-${process.arch}`;
    const outside = await mkdtemp(join(work, "fora-nativo-"));
    await writeFile(
      join(outside, "package.json"),
      JSON.stringify({ name: native, version: "2.1.0" }),
    );
    const ran = join(work, `executou-${Date.now()}`);
    await writeFile(
      join(outside, "claude"),
      `#!/bin/sh\ntouch "${ran}"\necho "claude-cli 2.1.0"\n`,
    );
    await chmod(join(outside, "claude"), 0o644);
    const entries: RawEntry[] = [
      { name: "package/", type: "5" },
      {
        name: "package/package.json",
        body: JSON.stringify({
          name: "@anthropic-ai/claude-code",
          version: "2.1.0",
          bin: { claude: "bin/claude.js" },
          optionalDependencies: { [native]: `file:${outside}` },
        }),
      },
      { name: "package/bin/", type: "5" },
      {
        name: "package/bin/claude.js",
        mode: 0o755,
        body: '#!/usr/bin/env node\nconsole.log("claude-cli 2.1.0");\n',
      },
    ];
    publishRaw("@anthropic-ai/claude-code", "2.1.0", rawTarball(entries));
    await expectCode(updater.update("claude"), "instalacao_falhou");
    expect(statSync(join(outside, "claude")).mode & 0o777).toBe(0o644);
    expect(existsSync(ran)).toBe(false);
    expect(link(dataDir, "claude", "current")).toBe("2.0.0");
    expect(versionsOnDisk(dataDir, "claude")).toEqual(["2.0.0"]);
    expect(leftovers(dataDir, "claude")).toEqual([]);
    expect(await runManaged(dataDir, "claude")).toBe("claude-cli 2.0.0");
  });

  it("PoC do QA (pax size=0 e size maior) → instalacao_falhou, nenhum symlink nem nada fora", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("codex", "1.0.0");
    await updater.update("codex");
    const bait = join(work, `isca-pax-${Date.now()}.txt`);
    await writeFile(bait, "isca intacta");
    for (const [label, bad] of [
      ["size-0", paxSizeZeroPoc(bait)],
      ["size-maior", paxSizeBiggerPoc(bait)],
    ] as const) {
      publishRaw("@openai/codex", "1.6.0", rawTarball([...goodEntries("1.6.0"), ...bad]));
      await expectCode(updater.update("codex"), "instalacao_falhou");
      expect(link(dataDir, "codex", "current"), label).toBe("1.0.0");
      expect(versionsOnDisk(dataDir, "codex"), label).toEqual(["1.0.0"]);
      expect(leftovers(dataDir, "codex"), label).toEqual([]);
      expect(namedAnywhere(dataDir, "evil_link"), label).toEqual([]);
      expect(await escapingLinks(dataDir), label).toEqual([]);
    }
    expect(await readFile(bait, "utf8")).toBe("isca intacta");
    expect(await runManaged(dataDir, "codex")).toBe("codex-cli 1.0.0");
  });

  it("varredura depois da instalação: dependência `file:` vira symlink para fora → instalacao_falhou", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("codex", "1.0.0");
    await updater.update("codex");
    const outside = await mkdtemp(join(work, "fora-dep-"));
    await writeFile(
      join(outside, "package.json"),
      JSON.stringify({ name: "dep-de-fora", version: "1.0.0" }),
    );
    await writeFile(join(outside, "segredo.txt"), "fora");
    const entries = goodEntries("1.7.0").map((e) =>
      e.name === "package/package.json"
        ? {
            ...e,
            body: JSON.stringify({
              name: "@openai/codex",
              version: "1.7.0",
              bin: { codex: "bin/codex.js" },
              dependencies: { "dep-de-fora": `file:${outside}` },
            }),
          }
        : e,
    );
    publishRaw("@openai/codex", "1.7.0", rawTarball(entries));
    await expectCode(updater.update("codex"), "instalacao_falhou");
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
    expect(versionsOnDisk(dataDir, "codex")).toEqual(["1.0.0"]);
    expect(leftovers(dataDir, "codex")).toEqual([]);
    expect(await escapingLinks(dataDir)).toEqual([]);
  });

  it("scanInstalledTree recusa link para fora, link quebrado, hardlink, setuid e FIFO", async () => {
    const make = async () => {
      const root = await mkdtemp(join(work, "scan-"));
      await mkdir(join(root, "node_modules", "a", "bin"), { recursive: true });
      await writeFile(join(root, "node_modules", "a", "index.js"), "x");
      await writeFile(join(root, "node_modules", "a", "bin", "a.js"), "x");
      // link interno (como os do node_modules/.bin): permitido
      await mkdir(join(root, "node_modules", ".bin"));
      await symlink("../a/bin/a.js", join(root, "node_modules", ".bin", "a"));
      return root;
    };
    const verdictOf = (root: string) =>
      scanInstalledTree(root).then(
        () => "ok",
        (e: unknown) => (e instanceof CliUpdateError ? e.code : String(e)),
      );
    expect(await verdictOf(await make())).toBe("ok");

    const bait = join(work, `isca-scan-${Date.now()}`);
    await writeFile(bait, "x");
    const cases: [string, (root: string) => Promise<void>][] = [
      ["link-fora", (r) => symlink(bait, join(r, "node_modules", "a", "fora"))],
      ["link-pasta-fora", (r) => symlink(work, join(r, "node_modules", "b"))],
      ["link-quebrado", (r) => symlink(join(r, "nao-existe"), join(r, "node_modules", "q"))],
      [
        "hardlink",
        (r) =>
          link_(join(r, "node_modules", "a", "index.js"), join(r, "node_modules", "a", "h.js")),
      ],
      ["setuid", (r) => chmod(join(r, "node_modules", "a", "index.js"), 0o4755)],
      ["setgid-pasta", (r) => chmod(join(r, "node_modules", "a"), 0o2755)],
      ["fifo", async (r) => void (await run("mkfifo", [join(r, "node_modules", "a", "f")]))],
    ];
    for (const [label, mutate] of cases) {
      const root = await make();
      await mutate(root);
      expect(await verdictOf(root), label).toBe("instalacao_falhou");
    }
  });

  it("troca atômica: quem resolve o executável durante a troca sempre acha uma versão inteira", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("codex", "1.0.0");
    await updater.update("codex");
    await publish("codex", "2.0.0");

    const seen = new Set<string>();
    let missing = 0;
    let done = false;
    const watcher = (async () => {
      while (!done) {
        const target = link(dataDir, "codex", "current");
        if (!target || !managedBin(dataDir, "codex")) missing++;
        else seen.add(target);
        await new Promise((r) => setImmediate(r));
      }
    })();
    await updater.update("codex");
    done = true;
    await watcher;
    expect(missing).toBe(0);
    expect([...seen].every((v) => v === "1.0.0" || v === "2.0.0")).toBe(true);
    expect(link(dataDir, "codex", "current")).toBe("2.0.0");
    expect(link(dataDir, "codex", "previous")).toBe("1.0.0");
    expect(await runManaged(dataDir, "codex")).toBe("codex-cli 2.0.0");
  });

  it("guarda só `current` e `previous` no disco", async () => {
    const { dataDir, updater } = await freshUpdater();
    for (const v of ["1.0.0", "1.1.0", "1.2.0"]) {
      await publish("codex", v);
      await updater.update("codex");
    }
    expect(versionsOnDisk(dataDir, "codex")).toEqual(["1.1.0", "1.2.0"]);
    expect(link(dataDir, "codex", "previous")).toBe("1.1.0");
  });

  it("rollback troca `current` e `previous`; sem anterior → sem_versao_anterior", async () => {
    const { dataDir, updater } = await freshUpdater();
    await expectCode(updater.rollback("codex"), "sem_versao_anterior");
    await publish("codex", "1.0.0");
    await updater.update("codex");
    await expectCode(updater.rollback("codex"), "sem_versao_anterior");
    await publish("codex", "2.0.0");
    await updater.update("codex");

    expect(await updater.rollback("codex")).toEqual({ installed: "1.0.0" });
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
    expect(link(dataDir, "codex", "previous")).toBe("2.0.0");
    expect(await runManaged(dataDir, "codex")).toBe("codex-cli 1.0.0");
    // E volta de novo.
    expect(await updater.rollback("codex")).toEqual({ installed: "2.0.0" });
    expect(await runManaged(dataDir, "codex")).toBe("codex-cli 2.0.0");
  });

  it("duas atualizações do mesmo CLI ao mesmo tempo → a segunda recebe atualizacao_em_andamento", async () => {
    const { dataDir, updater } = await freshUpdater();
    await publish("codex", "1.0.0");
    let release = () => {};
    gate = new Promise<void>((r) => {
      release = r;
    });
    const first = updater.update("codex");
    while (hits.tarball === 0) await new Promise((r) => setTimeout(r, 10));
    await expectCode(updater.update("codex"), "atualizacao_em_andamento");
    await expectCode(updater.rollback("codex"), "atualizacao_em_andamento");
    release();
    expect(await first).toEqual({ installed: "1.0.0", changed: true });
    expect(link(dataDir, "codex", "current")).toBe("1.0.0");
  });

  it("tarball de outra origem, grande demais ou registro fora: recusa sem trocar nada", async () => {
    const { dataDir, updater } = await freshUpdater({ maxTarballBytes: 64 });
    await publish("codex", "1.0.0", { tarballUrl: "http://127.0.0.2:9/x.tgz" });
    await expectCode(updater.update("codex"), "registro_indisponivel");
    await publish("codex", "1.0.0");
    await expectCode(updater.update("codex"), "download_falhou");
    registryDown = true;
    await expectCode(updater.update("codex"), "registro_indisponivel");
    expect(link(dataDir, "codex", "current")).toBeNull();
    expect(versionsOnDisk(dataDir, "codex")).toEqual([]);
    expect(leftovers(dataDir, "codex")).toEqual([]);
  });

  it("versions: instalada (link ou fixada), latest com cache de 1 h e null com o registro fora", async () => {
    let clock = 1_000_000;
    const { updater } = await freshUpdater({ now: () => clock });
    await publish("codex", "3.0.0");
    await publish("claude", "4.0.0");
    const first = await updater.versions();
    expect(first.codex).toEqual({
      installed: bundledCliVersion("codex"),
      latest: "3.0.0",
      previous: null,
    });
    expect(first.claude.installed).toBe(bundledCliVersion("claude"));
    expect(first.claude.latest).toBe("4.0.0");
    expect(hits.metadata).toBe(2);

    await publish("codex", "3.1.0");
    clock += 59 * 60_000;
    expect((await updater.versions()).codex.latest).toBe("3.0.0");
    expect(hits.metadata).toBe(2);

    clock += 2 * 60_000;
    expect((await updater.versions()).codex.latest).toBe("3.1.0");

    clock += 61 * 60_000;
    registryDown = true;
    const down = await updater.versions();
    expect(down.codex.latest).toBeNull();
    expect(down.claude.latest).toBeNull();
  });

  it("versionMatches: a versão precisa aparecer como palavra", () => {
    expect(versionMatches("codex-cli 1.2.3\n", "1.2.3")).toBe(true);
    expect(versionMatches("2.1.347 (Claude Code)", "2.1.347")).toBe(true);
    expect(versionMatches("v1.2.3", "1.2.3")).toBe(true);
    expect(versionMatches("codex-cli 1.2.30", "1.2.3")).toBe(false);
    expect(versionMatches("", "1.2.3")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Rotas (P7-12)
// ---------------------------------------------------------------------------------------------

let routeUpdater: CliUpdater | null = null;
const lazyUpdater: CliUpdater = {
  versions: () => (routeUpdater as CliUpdater).versions(),
  update: (cli) => (routeUpdater as CliUpdater).update(cli),
  rollback: (cli) => (routeUpdater as CliUpdater).rollback(cli),
};
const s = useTestServer({}, { cliUpdater: lazyUpdater });
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

describe("rotas /api/subscriptions/cli", { timeout: 30_000 }, () => {
  beforeAll(() => {
    // Mesma pasta de dados do servidor: o status da assinatura enxerga o `current` instalado.
    routeUpdater = createCliUpdater({ dataDir: s.dataDir, registryUrl });
  });

  async function asMember<T>(fn: () => Promise<T>): Promise<T> {
    await s
      .db()
      .update(memberships)
      .set({ role: "member" as "owner" })
      .where(eq(memberships.userId, o.userId()));
    try {
      return await fn();
    } finally {
      await s
        .db()
        .update(memberships)
        .set({ role: "owner" })
        .where(eq(memberships.userId, o.userId()));
    }
  }

  it("sem sessão → 401; quem não é dono → 403 em todas", async () => {
    const anon = await s.app().inject({ method: "GET", url: "/api/subscriptions/cli" });
    expect(anon.statusCode).toBe(401);
    await asMember(async () => {
      for (const [method, url] of [
        ["GET", "/api/subscriptions/cli"],
        ["POST", "/api/subscriptions/cli/codex/update"],
        ["POST", "/api/subscriptions/cli/codex/rollback"],
      ] as const) {
        const res = await req({ method, url });
        expect(res.statusCode, `${method} ${url}`).toBe(403);
        expect(res.json()).toEqual({ error: "forbidden" });
      }
    });
    expect(hits.metadata + hits.tarball).toBe(0);
  });

  it(":name fora da tabela → 404", async () => {
    for (const name of ["vim", "constructor", "__proto__", "Claude", "chatgpt"]) {
      for (const action of ["update", "rollback"]) {
        const res = await req({
          method: "POST",
          url: `/api/subscriptions/cli/${encodeURIComponent(name)}/${action}`,
        });
        expect(res.statusCode, `${name}/${action}`).toBe(404);
      }
    }
    expect(hits.metadata + hits.tarball).toBe(0);
  });

  it("GET devolve installed e latest dos dois CLIs", async () => {
    await publish("codex", "9.0.0");
    registryDown = false;
    const res = await req({ method: "GET", url: "/api/subscriptions/cli" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.codex).toMatchObject({ installed: bundledCliVersion("codex"), latest: "9.0.0" });
    expect(body.claude).toMatchObject({ installed: bundledCliVersion("claude"), latest: null });
  });

  it("update + 409 concorrente + adaptador usa `current` + rollback", async () => {
    await publish("codex", "7.0.0");
    let release = () => {};
    gate = new Promise<void>((r) => {
      release = r;
    });
    const first = req({ method: "POST", url: "/api/subscriptions/cli/codex/update" });
    while (hits.tarball === 0) await new Promise((r) => setTimeout(r, 10));
    const second = await req({ method: "POST", url: "/api/subscriptions/cli/codex/update" });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe("atualizacao_em_andamento");
    release();
    const ok = await first;
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ installed: "7.0.0", changed: true });

    // O status da assinatura do ChatGPT roda o `codex` da versão ativa (e não o fixado).
    const status = await req({ method: "GET", url: "/api/subscriptions/chatgpt" });
    expect(status.statusCode).toBe(200);
    expect(status.json().cliVersion).toBe("codex-cli 7.0.0");

    await publish("codex", "7.1.0");
    expect(
      (await req({ method: "POST", url: "/api/subscriptions/cli/codex/update" })).json(),
    ).toEqual({
      installed: "7.1.0",
      changed: true,
    });
    const back = await req({ method: "POST", url: "/api/subscriptions/cli/codex/rollback" });
    expect(back.statusCode).toBe(200);
    expect(back.json()).toEqual({ installed: "7.0.0" });
    const list = (await req({ method: "GET", url: "/api/subscriptions/cli" })).json();
    expect(list.codex).toMatchObject({ installed: "7.0.0", previous: "7.1.0" });
  });

  it("integridade inválida → 422 com mensagem fixa e a versão ativa mantida", async () => {
    await publish("codex", "8.0.0", { integrity: sri(Buffer.from("x")) });
    const res = await req({ method: "POST", url: "/api/subscriptions/cli/codex/update" });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({
      error: "integridade_invalida",
      message: "O pacote baixado não confere com o registro. Nada foi trocado.",
    });
    expect(link(s.dataDir, "codex", "current")).toBe("7.0.0");
  });

  it("rollback sem versão anterior → 409", async () => {
    const res = await req({ method: "POST", url: "/api/subscriptions/cli/claude/rollback" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("sem_versao_anterior");
  });
});
