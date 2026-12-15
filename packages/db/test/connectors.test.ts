import { randomBytes } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
  ConnectorValidationError,
  connectors,
  connectorTools,
  migrationsFolder,
  runMigrations,
  scoped,
} from "../src/index.ts";
import { makeWorkspace, useTestDb } from "../src/testing.ts";

const { db } = useTestDb();

/** Blob no formato do `encryptSecret` (`v1.<id>.<iv>.<tag>.<dados>`); o banco nunca decifra. */
const blob = (tag: string) => `v1.abcd1234.aXY.dGFn.${Buffer.from(tag).toString("base64url")}`;

async function setup() {
  const a = await makeWorkspace(db(), "A");
  const b = await makeWorkspace(db(), "B");
  return { a: scoped(db(), a.id), b: scoped(db(), b.id), aId: a.id, bId: b.id };
}

const httpTool = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `Ferramenta ${name}`,
  inputSchema: { type: "object", properties: { pedido: { type: "string" } } },
  method: "GET" as const,
  urlTemplate: "https://api.exemplo.com/pedidos/{{pedido}}",
  headers: [
    { name: "Authorization", value: null, secretRef: "token" },
    { name: "Accept", value: "application/json", secretRef: null },
  ],
  bodyTemplate: null,
  timeoutMs: 10_000,
  ...extra,
});

describe("connectors", () => {
  it("CRUD: insere, lista, busca, altera e remove só no próprio workspace", async () => {
    const { a, b } = await setup();
    const created = await a.connectors.insert({
      kind: "http",
      name: "Loja",
      description: "API da loja",
      allowedHosts: ["api.exemplo.com"],
      config: { baseUrl: "https://api.exemplo.com" },
    });
    expect(created).toMatchObject({
      kind: "http",
      name: "Loja",
      description: "API da loja",
      allowedHosts: ["api.exemplo.com"],
      config: { baseUrl: "https://api.exemplo.com" },
      status: "unknown",
      lastError: null,
      secrets: {},
    });

    expect((await a.connectors.list()).map((c) => c.id)).toEqual([created.id]);
    expect(await b.connectors.list()).toEqual([]);
    expect(await b.connectors.get(created.id)).toBeNull();
    expect((await a.connectors.get(created.id))?.name).toBe("Loja");

    const updated = await a.connectors.update(created.id, {
      name: "Loja nova",
      status: "error",
      lastError: "fora do ar",
      allowedHosts: ["api.exemplo.com", "*.exemplo.com"],
    });
    expect(updated).toMatchObject({
      name: "Loja nova",
      status: "error",
      lastError: "fora do ar",
      allowedHosts: ["api.exemplo.com", "*.exemplo.com"],
    });
    expect(await b.connectors.update(created.id, { name: "invadido" })).toBeNull();
    expect((await a.connectors.get(created.id))?.name).toBe("Loja nova");

    expect(await b.connectors.remove(created.id)).toBe(false);
    expect(await a.connectors.remove(created.id)).toBe(true);
    expect(await a.connectors.get(created.id)).toBeNull();
    expect(await a.connectors.remove(created.id)).toBe(false);
  });

  it("valida o tipo, o nome e os hosts", async () => {
    const { a } = await setup();
    await expect(a.connectors.insert({ kind: "ftp" as "http", name: "X" })).rejects.toBeInstanceOf(
      ConnectorValidationError,
    );
    await expect(a.connectors.insert({ kind: "http", name: "  " })).rejects.toBeInstanceOf(
      ConnectorValidationError,
    );
    await expect(
      a.connectors.insert({ kind: "http", name: "X", allowedHosts: ["https://x.com/a"] }),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it("segredos: list e get devolvem só a prévia; getSecrets devolve os cifrados", async () => {
    const { a, b } = await setup();
    const created = await a.connectors.insert({
      kind: "mcp",
      name: "MCP",
      config: { url: "https://mcp.exemplo.com/mcp", transport: "streamable_http" },
      secrets: { authorization: { encrypted: blob("Bearer segredo-1234"), preview: "••••1234" } },
    });
    const all = JSON.stringify([
      created,
      await a.connectors.list(),
      await a.connectors.get(created.id),
    ]);
    expect(all).not.toContain(blob("Bearer segredo-1234"));
    expect(all).not.toContain("secretsEncrypted");
    expect(created.secrets).toEqual({ authorization: "••••1234" });
    expect((await a.connectors.get(created.id))?.secrets).toEqual({ authorization: "••••1234" });
    expect(Object.keys(created)).not.toContain("secretsEncrypted");

    expect(await a.connectors.getSecrets(created.id)).toEqual({
      authorization: blob("Bearer segredo-1234"),
    });
    expect(await b.connectors.getSecrets(created.id)).toBeNull();

    // update: valor novo troca, null remove, ausente mantém
    const updated = await a.connectors.update(created.id, {
      secrets: {
        extra: { encrypted: blob("abc"), preview: "••••" },
      },
    });
    expect(updated?.secrets).toEqual({ authorization: "••••1234", extra: "••••" });
    await a.connectors.update(created.id, {
      secrets: {
        authorization: null,
        extra: { encrypted: blob("novo-9999"), preview: "••••9999" },
      },
    });
    expect(await a.connectors.getSecrets(created.id)).toEqual({ extra: blob("novo-9999") });
    expect((await a.connectors.get(created.id))?.secrets).toEqual({ extra: "••••9999" });
  });

  it("recusa segredo que não está cifrado ou prévia que vaza o valor", async () => {
    const { a } = await setup();
    await expect(
      a.connectors.insert({
        kind: "http",
        name: "X",
        secrets: { token: { encrypted: "texto-puro-123456", preview: "••••3456" } },
      }),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
    await expect(
      a.connectors.insert({
        kind: "http",
        name: "X",
        secrets: { token: { encrypted: blob("texto-puro-123456"), preview: "texto-puro-123456" } },
      }),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it("o banco recusa kind e status fora da lista (CHECK)", async () => {
    const { aId } = await setup();
    await expect(
      db()
        .insert(connectors)
        .values({ workspaceId: aId, kind: "ftp" as "http", name: "x" }),
    ).rejects.toThrow();
    await expect(
      db()
        .insert(connectors)
        .values({ workspaceId: aId, kind: "http", name: "x", status: "talvez" as "ok" }),
    ).rejects.toThrow();
  });
});

describe("connectorTools", () => {
  it("replaceForConnector cria, listFor lista por nome e update altera", async () => {
    const { a, b } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    const tools = await a.connectorTools.replaceForConnector(conn.id, [
      httpTool("buscar_pedido"),
      httpTool("criar_pedido", {
        method: "POST",
        bodyTemplate: { pedido: "{{pedido}}", fixo: 1 },
        timeoutMs: 30_000,
      }),
    ]);
    expect(tools?.map((t) => t.name)).toEqual(["buscar_pedido", "criar_pedido"]);

    const listed = await a.connectorTools.listFor(conn.id);
    expect(listed.map((t) => t.name)).toEqual(["buscar_pedido", "criar_pedido"]);
    expect(listed[1]).toMatchObject({
      connectorId: conn.id,
      method: "POST",
      bodyTemplate: { pedido: "{{pedido}}", fixo: 1 },
      timeoutMs: 30_000,
      enabled: true,
      headers: [
        { name: "Authorization", value: null, secretRef: "token" },
        { name: "Accept", value: "application/json", secretRef: null },
      ],
    });
    expect(await b.connectorTools.listFor(conn.id)).toEqual([]);

    const first = listed[0];
    if (!first) throw new Error("sem ferramenta");
    const changed = await a.connectorTools.update(first.id, { enabled: false, timeoutMs: 5_000 });
    expect(changed).toMatchObject({ enabled: false, timeoutMs: 5_000 });
    expect(await b.connectorTools.update(first.id, { enabled: true })).toBeNull();
  });

  it("replaceForConnector mantém o id das que continuam, apaga as que saíram e preserva enabled", async () => {
    const { a } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    const before = await a.connectorTools.replaceForConnector(conn.id, [
      httpTool("a_tool"),
      httpTool("b_tool"),
    ]);
    const aTool = before?.find((t) => t.name === "a_tool");
    if (!aTool) throw new Error("sem a_tool");
    await a.connectorTools.update(aTool.id, { enabled: false });

    const after = await a.connectorTools.replaceForConnector(conn.id, [
      httpTool("a_tool", { description: "nova descrição" }),
      httpTool("c_tool"),
    ]);
    expect(after?.map((t) => t.name)).toEqual(["a_tool", "c_tool"]);
    const aAfter = after?.find((t) => t.name === "a_tool");
    expect(aAfter).toMatchObject({ id: aTool.id, description: "nova descrição", enabled: false });

    const explicit = await a.connectorTools.replaceForConnector(conn.id, [
      httpTool("a_tool", { enabled: true }),
    ]);
    expect(explicit?.[0]).toMatchObject({ id: aTool.id, enabled: true });
  });

  it("replaceForConnector é atômico: uma inválida não grava nenhuma", async () => {
    const { a } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    await a.connectorTools.replaceForConnector(conn.id, [httpTool("antiga")]);
    await expect(
      a.connectorTools.replaceForConnector(conn.id, [httpTool("nova_ok"), httpTool("Nome Ruim")]),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
    expect((await a.connectorTools.listFor(conn.id)).map((t) => t.name)).toEqual(["antiga"]);

    // erro do banco no meio (nome repetido) também desfaz tudo
    await expect(
      a.connectorTools.replaceForConnector(conn.id, [httpTool("x_tool"), httpTool("x_tool")]),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
    expect((await a.connectorTools.listFor(conn.id)).map((t) => t.name)).toEqual(["antiga"]);
  });

  it("replaceForConnector de conector de outro workspace devolve null e não grava", async () => {
    const { a, b } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    expect(await b.connectorTools.replaceForConnector(conn.id, [httpTool("x_tool")])).toBeNull();
    expect(await a.connectorTools.listFor(conn.id)).toEqual([]);
  });

  it.each([
    ["maiúscula", "Buscar"],
    ["espaço", "buscar pedido"],
    ["hífen", "buscar-pedido"],
    ["vazio", ""],
    ["49 caracteres", "a".repeat(49)],
    ["acento", "ação"],
  ])("nome de ferramenta inválido (%s) → erro", async (_label, name) => {
    const { a } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    await expect(
      a.connectorTools.replaceForConnector(conn.id, [httpTool(name)]),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it("aceita nome com 48 caracteres, dígitos e _", async () => {
    const { a } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    const name = `a_1${"b".repeat(45)}`;
    const tools = await a.connectorTools.replaceForConnector(conn.id, [httpTool(name)]);
    expect(tools?.[0]?.name).toBe(name);
  });

  it("valida método, URL, cabeçalhos e tempo limite das ferramentas HTTP", async () => {
    const { a } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    const bad = [
      httpTool("t", { method: "TRACE" }),
      httpTool("t", { urlTemplate: "ftp://x.com/{{a}}" }),
      httpTool("t", { urlTemplate: null }),
      httpTool("t", { timeoutMs: 999 }),
      httpTool("t", { timeoutMs: 30_001 }),
      httpTool("t", { headers: [{ name: "X", value: "a", secretRef: "b" }] }),
      httpTool("t", { headers: [{ name: "X", value: null, secretRef: null }] }),
      httpTool("t", { headers: [{ name: "X Y", value: "a", secretRef: null }] }),
      httpTool("t", { inputSchema: { type: "string" } }),
    ];
    for (const tool of bad) {
      await expect(
        a.connectorTools.replaceForConnector(conn.id, [tool]),
        JSON.stringify(tool),
      ).rejects.toBeInstanceOf(ConnectorValidationError);
    }
    const one = (await a.connectorTools.replaceForConnector(conn.id, [httpTool("t")]))?.[0];
    if (!one) throw new Error("sem ferramenta");
    await expect(a.connectorTools.update(one.id, { name: "Ruim" })).rejects.toBeInstanceOf(
      ConnectorValidationError,
    );
    await expect(a.connectorTools.update(one.id, { timeoutMs: 0 })).rejects.toBeInstanceOf(
      ConnectorValidationError,
    );
  });

  it("ferramentas de MCP ficam sem método nem URL e padrão de 10 s", async () => {
    const { a } = await setup();
    const conn = await a.connectors.insert({
      kind: "mcp",
      name: "MCP",
      config: { url: "https://mcp.exemplo.com/mcp", transport: "sse" },
    });
    const tools = await a.connectorTools.replaceForConnector(conn.id, [
      { name: "buscar", description: "Busca", inputSchema: { type: "object" } },
    ]);
    expect(tools?.[0]).toMatchObject({
      method: null,
      urlTemplate: null,
      headers: [],
      bodyTemplate: null,
      timeoutMs: 10_000,
      enabled: true,
    });
    await expect(
      a.connectorTools.replaceForConnector(conn.id, [httpTool("com_metodo")]),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it("o banco recusa nome inválido e timeout fora da faixa (CHECK)", async () => {
    const { a, aId } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    const base = { workspaceId: aId, connectorId: conn.id, description: "", inputSchema: {} };
    await expect(
      db()
        .insert(connectorTools)
        .values({ ...base, name: "Nome Ruim" }),
    ).rejects.toThrow();
    await expect(
      db()
        .insert(connectorTools)
        .values({ ...base, name: "a".repeat(49) }),
    ).rejects.toThrow();
    await expect(
      db()
        .insert(connectorTools)
        .values({ ...base, name: "ok", timeoutMs: 31_000 }),
    ).rejects.toThrow();
    await expect(
      db()
        .insert(connectorTools)
        .values({ ...base, name: "ok", method: "TRACE" as "GET" }),
    ).rejects.toThrow();
  });

  it("apagar o conector apaga as ferramentas", async () => {
    const { a } = await setup();
    const conn = await a.connectors.insert({ kind: "http", name: "Loja" });
    const tools = await a.connectorTools.replaceForConnector(conn.id, [httpTool("x_tool")]);
    const ids = (tools ?? []).map((t) => t.id);
    expect(ids).toHaveLength(1);
    await a.connectors.remove(conn.id);
    expect(await a.connectorTools.getMany(ids)).toEqual([]);
    const left = await db().select().from(connectorTools);
    expect(left.filter((t) => ids.includes(t.id))).toEqual([]);
  });

  it("getMany devolve só ids do workspace e ignora ids inválidos", async () => {
    const { a, b } = await setup();
    const ca = await a.connectors.insert({ kind: "http", name: "A" });
    const cb = await b.connectors.insert({ kind: "http", name: "B" });
    const [ta] = (await a.connectorTools.replaceForConnector(ca.id, [httpTool("da_a")])) ?? [];
    const [tb] = (await b.connectorTools.replaceForConnector(cb.id, [httpTool("da_b")])) ?? [];
    if (!ta || !tb) throw new Error("sem ferramentas");

    const got = await a.connectorTools.getMany([ta.id, tb.id, "nao-e-uuid", ta.id]);
    expect(got.map((t) => t.id)).toEqual([ta.id]);
    expect(await a.connectorTools.getMany([])).toEqual([]);
    expect((await b.connectorTools.getMany([ta.id, tb.id])).map((t) => t.id)).toEqual([tb.id]);
  });
});

describe("migration 0008", () => {
  it("aplica sobre um banco que já está na 0007 sem perder dados", async () => {
    const admin = process.env.DATABASE_URL;
    if (!admin) throw new Error("DATABASE_URL não definida");
    const name = `botbot_test_${randomBytes(6).toString("hex")}`;
    const url = new URL(admin);
    url.pathname = `/${name}`;
    const dir = await mkdtemp(join(tmpdir(), "botbot-mig-"));
    const sqlAdmin = postgres(admin, { max: 1, onnotice: () => {} });
    await sqlAdmin.unsafe(`CREATE DATABASE ${name}`);
    const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
    try {
      // pasta de migrations só até a 0007
      await cp(migrationsFolder, dir, { recursive: true });
      const journalPath = join(dir, "meta", "_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
        entries: { idx: number; tag: string }[];
      };
      const tags = journal.entries.map((e) => e.tag);
      expect(tags[7]).toMatch(/^0007_/);
      expect(tags[8]).toMatch(/^0008_/);
      journal.entries = journal.entries.filter((e) => e.idx <= 7);
      await writeFile(journalPath, JSON.stringify(journal));
      await migrate(drizzle(sql), { migrationsFolder: dir });

      const [ws] =
        await sql`insert into workspaces (id, name) values (gen_random_uuid(), 'Antigo') returning id`;
      await sql`insert into ai_providers (id, workspace_id, kind, name) values (gen_random_uuid(), ${ws?.id}, 'fake', 'P')`;
      const before = await sql`select to_regclass('public.connectors') as t`;
      expect(before[0]?.t).toBeNull();

      await runMigrations(url.toString());

      const tables =
        await sql`select to_regclass('public.connectors') as c, to_regclass('public.connector_tools') as t`;
      expect(tables[0]).toEqual({ c: "connectors", t: "connector_tools" });
      const providers = await sql`select name from ai_providers where workspace_id = ${ws?.id}`;
      expect(providers.map((p) => p.name)).toEqual(["P"]);
      const s = scoped(drizzle(sql) as unknown as Parameters<typeof scoped>[0], ws?.id as string);
      const c = await s.connectors.insert({ kind: "http", name: "Novo" });
      expect(c.name).toBe("Novo");
    } finally {
      await sql.end();
      await sqlAdmin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await sqlAdmin.end();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
