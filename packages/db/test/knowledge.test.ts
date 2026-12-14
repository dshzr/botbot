import { describe, expect, it } from "vitest";
import { ParentGoneError, scoped, sql } from "../src/index.ts";
import { makeWorkspace, useTestDb } from "../src/testing.ts";

const t = useTestDb();

async function twoWorkspaces() {
  const db = t.db();
  return { db, a: await makeWorkspace(db, "A"), b: await makeWorkspace(db, "B") };
}

const chunk = (text: string, extra: Record<string, unknown> = {}) => ({
  text,
  title: null,
  tokens: Math.ceil(text.length / 4),
  ...extra,
});

describe("knowledge: FAQs, entradas e fontes", () => {
  it("cria FAQ, entrada e fonte e lê de volta", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const faq = await s.faqs.insert({ name: "Vendas" });
    expect(faq.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(faq.workspaceId).toBe(a.id);

    const entry = await s.faqEntries.insert({
      faqId: faq.id,
      question: "Qual o horário?",
      variations: ["Que horas abre?", "Abre quando?"],
      answer: "Das 9h às 18h.",
    });
    expect(entry.variations).toEqual(["Que horas abre?", "Abre quando?"]);
    expect((await s.faqEntries.get(entry.id))?.answer).toBe("Das 9h às 18h.");
    expect(await s.faqEntries.listFor(faq.id)).toHaveLength(1);

    const source = await s.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "Site",
      url: "https://exemplo.com",
    });
    expect(source.status).toBe("na_fila");
    expect(source.chunkCount).toBe(0);
    expect((await s.knowledgeSources.get(source.id))?.url).toBe("https://exemplo.com");
    expect(await s.knowledgeSources.listFor(faq.id)).toHaveLength(1);

    const upd = await s.knowledgeSources.update(source.id, { status: "erro", error: "x" });
    expect(upd).toMatchObject({ status: "erro", error: "x" });
    expect((await s.faqs.update(faq.id, { name: "Vendas 2" }))?.name).toBe("Vendas 2");
  });

  it("faqs.list(q) filtra por nome sem diferenciar maiúscula", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    await s.faqs.insert({ name: "Vendas" });
    await s.faqs.insert({ name: "Suporte" });
    await s.faqs.insert({ name: "Pós-VENDA" });
    expect((await s.faqs.list("ven")).map((f) => f.name).sort()).toEqual(["Pós-VENDA", "Vendas"]);
    expect(await s.faqs.list()).toHaveLength(3);
    expect(await s.faqs.list("100%")).toEqual([]);
  });

  it("apagar o FAQ apaga entradas, fontes e pedaços", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const faq = await s.faqs.insert({ name: "F" });
    const entry = await s.faqEntries.insert({ faqId: faq.id, question: "q", answer: "r" });
    const source = await s.knowledgeSources.insert({ faqId: faq.id, kind: "file", title: "a.txt" });
    await s.knowledgeChunks.replaceForSource(source.id, [chunk("um"), chunk("dois")]);
    await s.knowledgeChunks.replaceForEntry(entry.id, chunk("q r"));
    expect(await s.knowledgeChunks.countFor(faq.id)).toBe(3);

    expect((await s.faqs.remove(faq.id))?.id).toBe(faq.id);
    expect(await s.faqEntries.get(entry.id)).toBeNull();
    expect(await s.knowledgeSources.get(source.id)).toBeNull();
    expect(await s.knowledgeChunks.countFor(faq.id)).toBe(0);
    const rows = await db.execute(
      sql`select count(*)::int as n from knowledge_chunks where workspace_id = ${a.id}`,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("apagar fonte ou entrada apaga só os pedaços dela", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const faq = await s.faqs.insert({ name: "F" });
    const entry = await s.faqEntries.insert({ faqId: faq.id, question: "q", answer: "r" });
    const source = await s.knowledgeSources.insert({ faqId: faq.id, kind: "file", title: "a" });
    await s.knowledgeChunks.replaceForSource(source.id, [chunk("um")]);
    await s.knowledgeChunks.replaceForEntry(entry.id, chunk("q r"));
    await s.knowledgeSources.remove(source.id);
    expect(await s.knowledgeChunks.countFor(faq.id)).toBe(1);
    await s.faqEntries.remove(entry.id);
    expect(await s.knowledgeChunks.countFor(faq.id)).toBe(0);
  });
});

describe("knowledge: pedaços", () => {
  it("replaceForSource troca os pedaços da fonte; ord segue a ordem e chunkCount é atualizado", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const faq = await s.faqs.insert({ name: "F" });
    const source = await s.knowledgeSources.insert({ faqId: faq.id, kind: "file", title: "a" });
    await s.knowledgeChunks.replaceForSource(source.id, [chunk("velho 1"), chunk("velho 2")]);
    await s.knowledgeChunks.replaceForSource(source.id, [
      chunk("novo", { page: 3, embedding: Array(1024).fill(0.5), embeddingModel: "bge-m3" }),
    ]);
    expect(await s.knowledgeChunks.countFor(faq.id)).toBe(1);
    const rows = await db.execute(
      sql`select text, ord, page, embedding_model from knowledge_chunks where workspace_id = ${a.id}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ text: "novo", ord: 0, page: 3, embedding_model: "bge-m3" });
    expect((await s.knowledgeSources.get(source.id))?.chunkCount).toBe(1);
  });

  it("replaceForSource é transacional: falha no insert preserva os antigos", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const faq = await s.faqs.insert({ name: "F" });
    const source = await s.knowledgeSources.insert({ faqId: faq.id, kind: "file", title: "a" });
    await s.knowledgeChunks.replaceForSource(source.id, [chunk("antigo")]);
    await expect(
      s.knowledgeChunks.replaceForSource(source.id, [
        chunk("bom"),
        chunk("ruim", { embedding: [1, 2] }),
      ]),
    ).rejects.toThrow();
    const rows = await db.execute(
      sql`select text from knowledge_chunks where workspace_id = ${a.id}`,
    );
    expect(rows.map((r) => r.text)).toEqual(["antigo"]);
  });

  it("replaceForEntry troca o pedaço da entrada", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const faq = await s.faqs.insert({ name: "F" });
    const entry = await s.faqEntries.insert({ faqId: faq.id, question: "q", answer: "r" });
    await s.knowledgeChunks.replaceForEntry(entry.id, chunk("v1"));
    await s.knowledgeChunks.replaceForEntry(entry.id, chunk("v2"));
    const rows = await db.execute(
      sql`select text, entry_id from knowledge_chunks where workspace_id = ${a.id}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ text: "v2", entry_id: entry.id });
  });

  it("tsv é preenchida sozinha e acha 'horário' em português", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const faq = await s.faqs.insert({ name: "F" });
    const source = await s.knowledgeSources.insert({ faqId: faq.id, kind: "file", title: "a" });
    await s.knowledgeChunks.replaceForSource(source.id, [
      chunk("Nosso horário de atendimento"),
      chunk("Política de troca"),
    ]);
    const rows = await db.execute(
      sql`select text from knowledge_chunks where workspace_id = ${a.id} and tsv @@ websearch_to_tsquery('portuguese', 'horário')`,
    );
    expect(rows.map((r) => r.text)).toEqual(["Nosso horário de atendimento"]);
  });

  it("existem os índices HNSW (cosseno) e GIN", async () => {
    const { db } = await twoWorkspaces();
    const rows = await db.execute(
      sql`select indexdef from pg_indexes where tablename = 'knowledge_chunks'`,
    );
    const defs = rows.map((r) => String(r.indexdef));
    expect(defs.some((d) => /USING hnsw .*vector_cosine_ops/.test(d))).toBe(true);
    expect(defs.some((d) => /USING gin .*tsv/.test(d))).toBe(true);
  });
});

describe("knowledge: isolamento entre workspaces", () => {
  it("B não lista nem lê nada do A, nem altera ou apaga", async () => {
    const { db, a, b } = await twoWorkspaces();
    const sa = scoped(db, a.id);
    const sb = scoped(db, b.id);
    const faq = await sa.faqs.insert({ name: "Vendas" });
    const entry = await sa.faqEntries.insert({ faqId: faq.id, question: "q", answer: "r" });
    const source = await sa.knowledgeSources.insert({ faqId: faq.id, kind: "file", title: "a" });
    await sa.knowledgeChunks.replaceForSource(source.id, [chunk("x")]);

    expect(await sb.faqs.list()).toEqual([]);
    expect(await sb.faqs.get(faq.id)).toBeNull();
    expect(await sb.faqs.update(faq.id, { name: "Z" })).toBeNull();
    expect(await sb.faqs.remove(faq.id)).toBeNull();
    expect(await sb.faqEntries.listFor(faq.id)).toEqual([]);
    expect(await sb.faqEntries.get(entry.id)).toBeNull();
    expect(await sb.faqEntries.update(entry.id, { answer: "z" })).toBeNull();
    expect(await sb.faqEntries.remove(entry.id)).toBeNull();
    expect(await sb.knowledgeSources.listFor(faq.id)).toEqual([]);
    expect(await sb.knowledgeSources.get(source.id)).toBeNull();
    expect(await sb.knowledgeSources.update(source.id, { status: "erro" })).toBeNull();
    expect(await sb.knowledgeSources.remove(source.id)).toBeNull();
    expect(await sb.knowledgeChunks.countFor(faq.id)).toBe(0);
    await expect(sb.knowledgeChunks.replaceForSource(source.id, [chunk("y")])).rejects.toThrow(
      ParentGoneError,
    );
    await expect(sb.knowledgeChunks.replaceForEntry(entry.id, chunk("y"))).rejects.toThrow(
      ParentGoneError,
    );

    expect((await sa.faqs.get(faq.id))?.name).toBe("Vendas");
    expect(await sa.knowledgeChunks.countFor(faq.id)).toBe(1);
  });

  it("inserir entrada ou fonte com faqId de outro workspace lança", async () => {
    const { db, a, b } = await twoWorkspaces();
    const faqA = await scoped(db, a.id).faqs.insert({ name: "A" });
    const sb = scoped(db, b.id);
    await expect(
      sb.faqEntries.insert({ faqId: faqA.id, question: "q", answer: "r" }),
    ).rejects.toThrow();
    await expect(
      sb.knowledgeSources.insert({ faqId: faqA.id, kind: "file", title: "a" }),
    ).rejects.toThrow();
  });

  it("update ignora faqId: entrada e fonte não mudam de FAQ", async () => {
    const { db, a } = await twoWorkspaces();
    const s = scoped(db, a.id);
    const faq1 = await s.faqs.insert({ name: "1" });
    const faq2 = await s.faqs.insert({ name: "2" });
    const entry = await s.faqEntries.insert({ faqId: faq1.id, question: "q", answer: "r" });
    const source = await s.knowledgeSources.insert({ faqId: faq1.id, kind: "file", title: "a" });
    // O tipo do patch não aceita faqId; em runtime (JS/any) ele é descartado.
    const bad = { faqId: faq2.id, answer: "novo" } as never;
    expect((await s.faqEntries.update(entry.id, bad))?.faqId).toBe(faq1.id);
    expect(
      (await s.knowledgeSources.update(source.id, { ...(bad as object), title: "b" }))?.faqId,
    ).toBe(faq1.id);
  });

  it("ownedIds devolve só os ids do workspace", async () => {
    const { db, a, b } = await twoWorkspaces();
    const idA = (await scoped(db, a.id).faqs.insert({ name: "A" })).id;
    const idB = (await scoped(db, b.id).faqs.insert({ name: "B" })).id;
    expect(await scoped(db, a.id).faqs.ownedIds([idA, idB])).toEqual([idA]);
    expect(await scoped(db, a.id).faqs.ownedIds([])).toEqual([]);
  });
});

describe("workspaces: embeddings", () => {
  it("tem embedding_model padrão bge-m3 e provedor nulo", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = await scoped(db, a.id).workspace.get();
    expect(ws?.embeddingModel).toBe("bge-m3");
    expect(ws?.embeddingProviderId).toBeNull();
  });
});
