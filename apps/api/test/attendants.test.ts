import { defaultAttendantConfig } from "@botbot/core";
import { attendants, attendantVersions, eq, scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

const s = useTestServer();
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

async function create(name: string) {
  const res = await req({ method: "POST", url: "/api/attendants", payload: { name } });
  expect(res.statusCode).toBe(201);
  return res.json();
}

async function put(id: string, payload: unknown) {
  return req({ method: "PUT", url: `/api/attendants/${id}`, payload: payload as object });
}

describe("atendentes: criar, editar, versões", () => {
  let id = "";
  let v1Config: Record<string, unknown>;

  it("POST cria com a config padrão e a versão 1", async () => {
    const body = await create("Ana");
    id = body.id;
    expect(body).toMatchObject({ name: "Ana", status: "active", avatarUrl: null });
    expect(body.version).toMatchObject({ number: 1 });
    expect(body.config).toEqual(defaultAttendantConfig("Ana"));
    v1Config = body.config;

    const versions = await s
      .db()
      .select()
      .from(attendantVersions)
      .where(eq(attendantVersions.attendantId, id));
    expect(versions).toHaveLength(1);
    expect(versions[0]?.createdBy).toBe(o.userId());
    const [row] = await s.db().select().from(attendants).where(eq(attendants.id, id));
    expect(row?.currentVersionId).toBe(versions[0]?.id);
  });

  it("POST sem nome → 400", async () => {
    const res = await req({ method: "POST", url: "/api/attendants", payload: { name: "  " } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_body");
  });

  it("GET lista com os campos do resumo e filtra por q", async () => {
    await create("Bruno Vendas");
    const all = await req({ method: "GET", url: "/api/attendants" });
    expect(all.statusCode).toBe(200);
    const list = all.json();
    expect(list).toHaveLength(2);
    expect(Object.keys(list[0]).sort()).toEqual(
      ["avatarUrl", "id", "lastMessageAt", "name", "status"].sort(),
    );
    const filtered = await req({ method: "GET", url: "/api/attendants?q=bruno" });
    expect(filtered.json().map((a: { name: string }) => a.name)).toEqual(["Bruno Vendas"]);
  });

  it("GET :id devolve atendente, config e versão atual", async () => {
    const res = await req({ method: "GET", url: `/api/attendants/${id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id, name: "Ana", version: { number: 1 } });
    expect(res.json().config).toEqual(v1Config);
  });

  it("PUT gera a versão 2 e mantém a 1", async () => {
    const config = structuredClone(v1Config) as ReturnType<typeof defaultAttendantConfig>;
    config.prompt.instructions = "Instruções novas";
    const res = await put(id, { name: "Ana Maria", status: "paused", config });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: "Ana Maria",
      status: "paused",
      version: { number: 2 },
    });
    expect(res.json().config.prompt.instructions).toBe("Instruções novas");

    const versions = await req({ method: "GET", url: `/api/attendants/${id}/versions` });
    expect(versions.statusCode).toBe(200);
    const list = versions.json();
    expect(list.map((v: { number: number }) => v.number)).toEqual([2, 1]);
    expect(list[1].config).toEqual(v1Config);
  });

  it("restaurar a 1 gera a 3 com a config da 1", async () => {
    const versions = (await req({ method: "GET", url: `/api/attendants/${id}/versions` })).json();
    const v1 = versions.find((v: { number: number }) => v.number === 1);
    const res = await req({
      method: "POST",
      url: `/api/attendants/${id}/versions/${v1.id}/restore`,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().version.number).toBe(3);
    expect(res.json().config).toEqual(v1Config);
    const after = (await req({ method: "GET", url: `/api/attendants/${id}/versions` })).json();
    expect(after.map((v: { number: number }) => v.number)).toEqual([3, 2, 1]);
  });

  it("config inválida → 400 com o caminho do campo", async () => {
    const config = structuredClone(v1Config) as ReturnType<typeof defaultAttendantConfig>;
    config.model.maxOutputTokens = 10;
    const res = await put(id, { config });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: "invalid_body",
      issues: [expect.objectContaining({ path: "model.maxOutputTokens" })],
    });
    expect(typeof res.json().issues[0].message).toBe("string");
    // Nada mudou.
    const versions = (await req({ method: "GET", url: `/api/attendants/${id}/versions` })).json();
    expect(versions).toHaveLength(3);
  });

  it("PUT sem config → 400", async () => {
    const res = await put(id, { name: "x" });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].path).toBe("config");
  });

  it("palavras-chave em branco são descartadas, não rejeitadas", async () => {
    const config = structuredClone(v1Config) as ReturnType<typeof defaultAttendantConfig>;
    (config.safety.handoff as { keywords: string[] }).keywords = ["  humano ", "", "   "];
    (config.safety as { forbiddenTopics: string[] }).forbiddenTopics = ["", "política"];
    const res = await put(id, { config });
    expect(res.statusCode).toBe(200);
    expect(res.json().config.safety.handoff.keywords).toEqual(["humano"]);
    expect(res.json().config.safety.forbiddenTopics).toEqual(["política"]);
  });

  it("PUTs simultâneos geram números de versão distintos", async () => {
    const before = (await req({ method: "GET", url: `/api/attendants/${id}/versions` })).json();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => {
        const config = structuredClone(v1Config) as ReturnType<typeof defaultAttendantConfig>;
        config.prompt.instructions = `concorrente ${i}`;
        return put(id, { config });
      }),
    );
    for (const r of results) expect(r.statusCode).toBe(200);
    const numbers = results.map((r) => r.json().version.number as number);
    expect(new Set(numbers).size).toBe(6);
    const after = (await req({ method: "GET", url: `/api/attendants/${id}/versions` })).json();
    expect(after).toHaveLength(before.length + 6);
    // O atual aponta para a maior versão.
    const current = (await req({ method: "GET", url: `/api/attendants/${id}` })).json();
    expect(current.version.number).toBe(after[0].number);
  });

  it("versions devolve cada config com os padrões aplicados", async () => {
    const tmp = await create("Config antiga");
    // Versão gravada com uma config parcial (como uma config de antes de campos novos).
    await scoped(s.db(), o.workspaceId()).attendantVersions.insert({
      attendantId: tmp.id,
      number: 2,
      config: { prompt: { instructions: "antiga" } },
      createdBy: o.userId(),
    });
    const res = await req({ method: "GET", url: `/api/attendants/${tmp.id}/versions` });
    const v2 = res.json().find((v: { number: number }) => v.number === 2);
    expect(v2.config.prompt.instructions).toBe("antiga");
    expect(v2.config.model.maxOutputTokens).toBe(1024);
    expect(v2.config.safety.handoff.keywords).toEqual([]);
  });

  it("restaurar versão de outro atendente → 404", async () => {
    const other = await create("Outro");
    const res = await req({
      method: "POST",
      url: `/api/attendants/${id}/versions/${other.version.id}/restore`,
    });
    expect(res.statusCode).toBe(404);
  });

  it("DELETE remove o atendente e as versões", async () => {
    const tmp = await create("Temporário");
    const res = await req({ method: "DELETE", url: `/api/attendants/${tmp.id}` });
    expect(res.statusCode).toBe(204);
    expect((await req({ method: "GET", url: `/api/attendants/${tmp.id}` })).statusCode).toBe(404);
    const versions = await s
      .db()
      .select()
      .from(attendantVersions)
      .where(eq(attendantVersions.attendantId, tmp.id));
    expect(versions).toHaveLength(0);
  });
});

describe("atendentes: ações em lote", () => {
  let a = "";
  let b = "";
  let foreignId = "";
  let otherWs = "";

  beforeAll(async () => {
    a = (await create("Lote A")).id;
    b = (await create("Lote B")).id;
    const other = await makeWorkspace(s.db(), "Outro lote");
    otherWs = other.id;
    const row = await scoped(s.db(), other.id).attendants.insert({ name: "Alheio" });
    foreignId = row.id;
  });

  it("pause/activate só nos ids do workspace; alheios são ignorados", async () => {
    const res = await req({
      method: "POST",
      url: "/api/attendants/bulk",
      payload: { ids: [a, b, foreignId, "nao-uuid"], action: "pause" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ affected: 2 });
    const foreign = await scoped(s.db(), otherWs).attendants.get(foreignId);
    expect(foreign?.status).toBe("active");
    expect((await req({ method: "GET", url: `/api/attendants/${a}` })).json().status).toBe(
      "paused",
    );

    const act = await req({
      method: "POST",
      url: "/api/attendants/bulk",
      payload: { ids: [a], action: "activate" },
    });
    expect(act.json()).toEqual({ affected: 1 });
  });

  it("delete em lote não apaga atendente de outro workspace", async () => {
    const res = await req({
      method: "POST",
      url: "/api/attendants/bulk",
      payload: { ids: [a, b, foreignId], action: "delete" },
    });
    expect(res.json()).toEqual({ affected: 2 });
    expect(await scoped(s.db(), otherWs).attendants.get(foreignId)).not.toBeNull();
    expect((await req({ method: "GET", url: `/api/attendants/${a}` })).statusCode).toBe(404);
  });

  it("ação desconhecida → 400", async () => {
    const res = await req({
      method: "POST",
      url: "/api/attendants/bulk",
      payload: { ids: [a], action: "explodir" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("atendentes: isolamento entre workspaces", () => {
  let foreignId = "";
  let foreignVersionId = "";

  beforeAll(async () => {
    const other = await makeWorkspace(s.db(), "Vizinho");
    const sc = scoped(s.db(), other.id);
    const row = await sc.attendants.insert({ name: "Do vizinho" });
    const v = await sc.attendantVersions.insert({
      attendantId: row.id,
      number: 1,
      config: defaultAttendantConfig("Do vizinho"),
      createdBy: "alguem",
    });
    await sc.attendants.update(row.id, { currentVersionId: v.id });
    foreignId = row.id;
    foreignVersionId = v.id;
  });

  it("atendente de outro workspace → 404 em todas as rotas", async () => {
    const config = defaultAttendantConfig("x");
    const calls: InjectOptions[] = [
      { method: "GET", url: `/api/attendants/${foreignId}` },
      { method: "PUT", url: `/api/attendants/${foreignId}`, payload: { config } },
      { method: "GET", url: `/api/attendants/${foreignId}/versions` },
      {
        method: "POST",
        url: `/api/attendants/${foreignId}/versions/${foreignVersionId}/restore`,
      },
      {
        method: "POST",
        url: `/api/attendants/${foreignId}/playground`,
        payload: { messages: [{ role: "contact", text: "oi", at: new Date().toISOString() }] },
      },
      { method: "DELETE", url: `/api/attendants/${foreignId}` },
    ];
    for (const c of calls) {
      const res = await req(c);
      expect(res.statusCode, `${c.method} ${c.url}`).toBe(404);
      expect(res.body).not.toContain("Do vizinho");
    }
    const list = await req({ method: "GET", url: "/api/attendants" });
    expect(list.body).not.toContain(foreignId);
    // Continua lá.
    const [row] = await s.db().select().from(attendants).where(eq(attendants.id, foreignId));
    expect(row?.name).toBe("Do vizinho");
  });

  it("versão de outro workspace num atendente meu → 404", async () => {
    const mine = await create("Meu");
    const res = await req({
      method: "POST",
      url: `/api/attendants/${mine.id}/versions/${foreignVersionId}/restore`,
    });
    expect(res.statusCode).toBe(404);
  });

  it("id que não é UUID → 404", async () => {
    for (const c of [
      { method: "GET", url: "/api/attendants/abc" },
      { method: "PUT", url: "/api/attendants/abc", payload: { config: {} } },
      { method: "GET", url: "/api/attendants/abc/versions" },
      { method: "DELETE", url: "/api/attendants/abc" },
      { method: "POST", url: "/api/attendants/abc/playground", payload: { messages: [] } },
    ] as InjectOptions[]) {
      expect((await req(c)).statusCode, `${c.method} ${c.url}`).toBe(404);
    }
    const mine = await create("Meu 2");
    const res = await req({
      method: "POST",
      url: `/api/attendants/${mine.id}/versions/xyz/restore`,
    });
    expect(res.statusCode).toBe(404);
  });

  it("sem sessão → 401", async () => {
    const res = await s.app().inject({ method: "GET", url: "/api/attendants" });
    expect(res.statusCode).toBe(401);
  });
});
