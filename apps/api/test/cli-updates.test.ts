import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { bundledCliVersion, managedBin } from "@botbot/agent";
import { eq, memberships } from "@botbot/db";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CliUpdateError,
  type CliUpdater,
  createCliUpdater,
  versionMatches,
} from "../src/services/cli-updates.ts";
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
    const { dataDir, updater } = await freshUpdater({ versionTimeoutMs: 300 });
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
