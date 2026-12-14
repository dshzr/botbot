import { describe, expect, it } from "vitest";
import { newId, scoped } from "../src/index.ts";
import { makeWorkspace, useTestDb } from "../src/testing.ts";

const t = useTestDb();

async function twoWorkspaces() {
  const db = t.db();
  return { db, a: await makeWorkspace(db, "A"), b: await makeWorkspace(db, "B") };
}

const providerInput = { kind: "openai", name: "OpenAI" } as const;

describe("scoped: atendentes", () => {
  it("um workspace não lê atendente de outro", async () => {
    const { db, a, b } = await twoWorkspaces();
    const att = await scoped(db, a.id).attendants.insert({ name: "Ana" });
    expect(await scoped(db, b.id).attendants.get(att.id)).toBeNull();
    expect(await scoped(db, b.id).attendants.list()).toEqual([]);
    await expect(scoped(db, b.id).attendants.update(att.id, { name: "X" })).resolves.toBeNull();
    await expect(scoped(db, b.id).attendants.remove(att.id)).resolves.toBeNull();
    // nada mudou para o dono
    expect((await scoped(db, a.id).attendants.get(att.id))?.name).toBe("Ana");
  });

  it("insere com id UUID v7, defaults e timestamps; lista, atualiza e remove no próprio workspace", async () => {
    const { db, a } = await twoWorkspaces();
    const repo = scoped(db, a.id).attendants;
    const att = await repo.insert({ name: "Bia" });
    expect(att.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(att.workspaceId).toBe(a.id);
    expect(att.status).toBe("active");
    expect(await repo.list()).toHaveLength(1);

    const updated = await repo.update(att.id, { name: "Bia 2", status: "paused" });
    expect(updated).toMatchObject({ name: "Bia 2", status: "paused" });
    expect(updated?.updatedAt.getTime()).toBeGreaterThanOrEqual(att.updatedAt.getTime());

    expect((await repo.remove(att.id))?.id).toBe(att.id);
    expect(await repo.get(att.id)).toBeNull();
  });

  it("update não deixa trocar o workspace", async () => {
    const { db, a, b } = await twoWorkspaces();
    const att = await scoped(db, a.id).attendants.insert({ name: "Ana" });
    const updated = await scoped(db, a.id).attendants.update(att.id, {
      name: "Ana",
      workspaceId: b.id,
    } as never);
    expect(updated?.workspaceId).toBe(a.id);
  });
});

describe("scoped: versão atual do atendente", () => {
  it("só aceita versão do próprio atendente", async () => {
    const { db, a, b } = await twoWorkspaces();
    const sa = scoped(db, a.id);
    const att = await sa.attendants.insert({ name: "Ana" });
    const other = await sa.attendants.insert({ name: "Outra" });
    const mk = (attendantId: string) =>
      sa.attendantVersions.insert({ attendantId, number: 1, config: {}, createdBy: "u" });
    const own = await mk(att.id);
    const sameWsOther = await mk(other.id);
    const sb = scoped(db, b.id);
    const attB = await sb.attendants.insert({ name: "B" });
    const foreign = await sb.attendantVersions.insert({
      attendantId: attB.id,
      number: 1,
      config: {},
      createdBy: "u",
    });

    await expect(sa.attendants.update(att.id, { currentVersionId: foreign.id })).rejects.toThrow(
      /versão/,
    );
    await expect(
      sa.attendants.update(att.id, { currentVersionId: sameWsOther.id }),
    ).rejects.toThrow(/versão/);
    expect(
      (await sa.attendants.update(att.id, { currentVersionId: own.id }))?.currentVersionId,
    ).toBe(own.id);
    expect(
      (await sa.attendants.update(att.id, { currentVersionId: null }))?.currentVersionId,
    ).toBeNull();
  });

  it("insert recusa currentVersionId", async () => {
    const { db, a } = await twoWorkspaces();
    await expect(
      scoped(db, a.id).attendants.insert({ name: "X", currentVersionId: newId() }),
    ).rejects.toThrow(/versão/);
  });
});

describe("scoped: cache de modelos", () => {
  it("isola get/put por workspace", async () => {
    const { db, a, b } = await twoWorkspaces();
    const prov = await scoped(db, a.id).providers.insert(providerInput);
    const sa = scoped(db, a.id).providers.modelsCache;
    const sb = scoped(db, b.id).providers.modelsCache;
    expect(await sa.get(prov.id)).toBeNull();
    await sa.put(prov.id, ["m1"]);
    await sa.put(prov.id, ["m1", "m2"]);
    expect((await sa.get(prov.id))?.models).toEqual(["m1", "m2"]);
    expect(await sb.get(prov.id)).toBeNull();
    await expect(sb.put(prov.id, ["x"])).rejects.toThrow(/provedor/);
    expect((await sa.get(prov.id))?.models).toEqual(["m1", "m2"]);
  });

  it("remove apaga só o cache do próprio workspace", async () => {
    const { db, a, b } = await twoWorkspaces();
    const prov = await scoped(db, a.id).providers.insert(providerInput);
    const sa = scoped(db, a.id).providers.modelsCache;
    await sa.put(prov.id, ["m1"]);
    expect(await scoped(db, b.id).providers.modelsCache.remove(prov.id)).toBeNull();
    expect((await sa.get(prov.id))?.models).toEqual(["m1"]);
    expect((await sa.remove(prov.id))?.providerId).toBe(prov.id);
    expect(await sa.get(prov.id)).toBeNull();
    expect(await sa.remove(prov.id)).toBeNull();
  });
});

describe("scoped: versões de atendente", () => {
  it("insere, lista por atendente e isola entre workspaces", async () => {
    const { db, a, b } = await twoWorkspaces();
    const sa = scoped(db, a.id);
    const att = await sa.attendants.insert({ name: "Ana" });
    const v1 = await sa.attendantVersions.insert({
      attendantId: att.id,
      number: 1,
      config: { prompt: "oi" },
      createdBy: "user-1",
    });
    const v2 = await sa.attendantVersions.insert({
      attendantId: att.id,
      number: 2,
      config: { prompt: "olá" },
      createdBy: "user-1",
    });
    expect((await sa.attendantVersions.listFor(att.id)).map((v) => v.number)).toEqual([2, 1]);
    expect((await sa.attendantVersions.get(v1.id))?.config).toEqual({ prompt: "oi" });

    const sb = scoped(db, b.id);
    expect(await sb.attendantVersions.get(v2.id)).toBeNull();
    expect(await sb.attendantVersions.listFor(att.id)).toEqual([]);
  });

  it("número único por atendente", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const att = await s.attendants.insert({ name: "Ana" });
    const input = { attendantId: att.id, number: 1, config: {}, createdBy: "u" };
    await s.attendantVersions.insert(input);
    await expect(s.attendantVersions.insert(input)).rejects.toThrow();
  });

  it("recusa versão apontando para atendente de outro workspace", async () => {
    const { db, a, b } = await twoWorkspaces();
    const att = await scoped(db, a.id).attendants.insert({ name: "Ana" });
    await expect(
      scoped(db, b.id).attendantVersions.insert({
        attendantId: att.id,
        number: 1,
        config: {},
        createdBy: "u",
      }),
    ).rejects.toThrow(/atendente/);
  });
});

describe("scoped: provedores", () => {
  it("insere com defaults e isola get/list/update/remove entre workspaces", async () => {
    const { db, a, b } = await twoWorkspaces();
    const prov = await scoped(db, a.id).providers.insert({
      ...providerInput,
      secretEnc: "enc",
      secretLast4: "abcd",
    });
    expect(prov).toMatchObject({ status: "unknown", baseUrl: null, lastError: null });

    const sb = scoped(db, b.id).providers;
    expect(await sb.get(prov.id)).toBeNull();
    expect(await sb.list()).toEqual([]);
    expect(await sb.update(prov.id, { name: "X" })).toBeNull();
    expect(await sb.remove(prov.id)).toBeNull();

    const sa = scoped(db, a.id).providers;
    expect(await sa.list()).toHaveLength(1);
    expect(await sa.update(prov.id, { status: "error", lastError: "boom" })).toMatchObject({
      status: "error",
      lastError: "boom",
    });
    expect((await sa.remove(prov.id))?.id).toBe(prov.id);
    expect(await sa.get(prov.id)).toBeNull();
  });
});

describe("scoped: execuções", () => {
  async function setup() {
    const { db, a, b } = await twoWorkspaces();
    const sa = scoped(db, a.id);
    const att = await sa.attendants.insert({ name: "Ana" });
    const ver = await sa.attendantVersions.insert({
      attendantId: att.id,
      number: 1,
      config: {},
      createdBy: "u",
    });
    return { db, a, b, sa, att, ver };
  }
  const base = { providerKind: "fake", model: "m", durationMs: 12, status: "ok" } as const;

  it("insere execução com custo opcional", async () => {
    const { sa, att, ver, a } = await setup();
    const run = await sa.runs.insert({
      ...base,
      attendantId: att.id,
      attendantVersionId: ver.id,
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(run).toMatchObject({ workspaceId: a.id, costUsd: null, conversationId: null });
  });

  it("recusa execução de atendente ou versão de outro workspace", async () => {
    const { db, b, att, ver } = await setup();
    await expect(
      scoped(db, b.id).runs.insert({
        ...base,
        attendantId: att.id,
        attendantVersionId: ver.id,
      }),
    ).rejects.toThrow(/atendente/);
  });

  it("recusa atendente próprio com versão de outro workspace", async () => {
    const { db, a, b } = await twoWorkspaces();
    const attA = await scoped(db, a.id).attendants.insert({ name: "A" });
    const sb = scoped(db, b.id);
    const attB = await sb.attendants.insert({ name: "B" });
    const foreign = await sb.attendantVersions.insert({
      attendantId: attB.id,
      number: 1,
      config: {},
      createdBy: "u",
    });
    await expect(
      scoped(db, a.id).runs.insert({
        ...base,
        attendantId: attA.id,
        attendantVersionId: foreign.id,
      }),
    ).rejects.toThrow(/versão/);
  });

  it("recusa versão que não pertence ao atendente informado", async () => {
    const { db, a, sa, ver } = await setup();
    const other = await sa.attendants.insert({ name: "Outra" });
    await expect(
      scoped(db, a.id).runs.insert({
        ...base,
        attendantId: other.id,
        attendantVersionId: ver.id,
      }),
    ).rejects.toThrow(/versão/);
  });
});

describe("esquema", () => {
  it("tem a extensão vector, índices por workspace_id e newId é UUID v7", async () => {
    const db = t.db();
    const ext = await db.execute(`select extname from pg_extension where extname = 'vector'`);
    expect(ext).toHaveLength(1);
    const idx = await db.execute(
      `select tablename from pg_indexes where schemaname = 'public' and indexdef ilike '%(workspace_id)%'`,
    );
    const tables = new Set(idx.map((r) => r.tablename));
    for (const name of [
      "memberships",
      "ai_providers",
      "attendants",
      "attendant_versions",
      "agent_runs",
    ]) {
      expect(tables.has(name), name).toBe(true);
    }
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
  });
});
