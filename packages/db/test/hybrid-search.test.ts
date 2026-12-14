import { describe, expect, it } from "vitest";
import { knowledgeChunks, scoped, sql } from "../src/index.ts";
import { makeWorkspace, useTestDb } from "../src/testing.ts";

const t = useTestDb();

/** Vetor de 1024 posições: `hot` posições valem 1, o resto 0 (cosseno por direção). */
function vec(...hot: number[]): number[] {
  const v = new Array<number>(1024).fill(0);
  for (const i of hot) v[i] = 1;
  return v;
}

async function seed() {
  const db = t.db();
  const a = await makeWorkspace(db, "A");
  const b = await makeWorkspace(db, "B");
  const sa = scoped(db, a.id);
  const faq = await sa.faqs.insert({ name: "Geral" });
  const source = await sa.knowledgeSources.insert({
    faqId: faq.id,
    kind: "url",
    title: "Site da loja",
    url: "https://exemplo.com",
  });
  const model = "m1";
  const mk = (text: string, embedding: number[], extra: Record<string, unknown> = {}) => ({
    text,
    title: null,
    page: null,
    tokens: Math.ceil(text.length / 4),
    embedding,
    embeddingModel: model,
    ...extra,
  });
  await sa.knowledgeChunks.replaceForSource(source.id, [
    mk("horário de atendimento é das 8h às 18h", vec(0), { page: 2, title: "Horários" }),
    mk("aceitamos Pix e cartão", vec(1)),
    mk("entregamos em todo o Brasil", vec(2)),
  ]);
  return { db, a, b, sa, faq, model };
}

describe("knowledge.hybridSearch", () => {
  it("o vetor mais próximo vem primeiro, com título, página e fonte", async () => {
    const { sa, faq, model } = await seed();
    const hits = await sa.knowledge.hybridSearch({
      faqIds: [faq.id],
      embedding: vec(0, 5),
      embeddingModel: model,
      text: "que horas vocês abrem",
      limit: 3,
    });
    expect(hits[0]).toMatchObject({
      text: "horário de atendimento é das 8h às 18h",
      title: "Horários",
      page: 2,
      sourceTitle: "Site da loja",
      faqId: faq.id,
    });
    expect(hits[0]?.score).toBeGreaterThan(0);
  });

  it("a busca textual exata acha o pedaço mesmo com embedding sem relação", async () => {
    const { sa, faq, model } = await seed();
    const hits = await sa.knowledge.hybridSearch({
      faqIds: [faq.id],
      embedding: vec(900),
      embeddingModel: model,
      text: "Pix",
      limit: 1,
    });
    expect(hits[0]?.text).toBe("aceitamos Pix e cartão");
  });

  it("nunca devolve pedaço de outro workspace, mesmo com o faqId dele", async () => {
    const { db, b, faq, model } = await seed();
    const hits = await scoped(db, b.id).knowledge.hybridSearch({
      faqIds: [faq.id],
      embedding: vec(0),
      embeddingModel: model,
      text: "Pix atendimento",
      limit: 5,
    });
    expect(hits).toEqual([]);
  });

  it("pedaço de modelo antigo só entra pela parte textual", async () => {
    const { db, a, sa, faq, model } = await seed();
    await db.insert(knowledgeChunks).values({
      workspaceId: a.id,
      faqId: faq.id,
      text: "frete grátis acima de cem reais",
      tokens: 8,
      embedding: vec(7),
      embeddingModel: "antigo",
    });
    const porVetor = await sa.knowledge.hybridSearch({
      faqIds: [faq.id],
      embedding: vec(7),
      embeddingModel: model,
      text: "zzzz",
      limit: 10,
    });
    expect(porVetor.map((h) => h.text)).not.toContain("frete grátis acima de cem reais");
    const porTexto = await sa.knowledge.hybridSearch({
      faqIds: [faq.id],
      embedding: vec(7),
      embeddingModel: model,
      text: "frete",
      limit: 10,
    });
    expect(porTexto.map((h) => h.text)).toContain("frete grátis acima de cem reais");
  });

  it("entrada manual traz sourceTitle nulo", async () => {
    const { sa, faq, model } = await seed();
    const entry = await sa.faqEntries.insert({
      faqId: faq.id,
      question: "Tem garantia?",
      answer: "Sim, 90 dias.",
    });
    await sa.knowledgeChunks.replaceForEntry(entry.id, {
      text: "Tem garantia?\n\nSim, 90 dias.",
      title: "Tem garantia?",
      page: null,
      tokens: 8,
      embedding: vec(3),
      embeddingModel: model,
    });
    const [hit] = await sa.knowledge.hybridSearch({
      faqIds: [faq.id],
      embedding: vec(3),
      embeddingModel: model,
      text: "garantia",
      limit: 1,
    });
    expect(hit).toMatchObject({ title: "Tem garantia?", sourceTitle: null });
  });

  it("faqIds vazio devolve [] sem consultar o banco", async () => {
    const { sa, model } = await seed();
    expect(
      await sa.knowledge.hybridSearch({
        faqIds: [],
        embedding: vec(0),
        embeddingModel: model,
        text: "Pix",
        limit: 5,
      }),
    ).toEqual([]);
  });

  it("o índice HNSW atende a consulta vetorial com os filtros de FAQ e modelo", async () => {
    const { db, a, faq, model } = await seed();
    await db.execute(sql`
      insert into knowledge_chunks (id, workspace_id, faq_id, text, tokens, embedding, embedding_model)
      select gen_random_uuid(), ${a.id}::uuid, ${faq.id}::uuid, 'texto ' || g, 5,
        (select array_agg(random())::vector from generate_series(1, 1024) where g > 0), ${model}
      from generate_series(1, 200) g`);
    await db.execute(sql`analyze knowledge_chunks`);
    // Sem ordenação explícita, só o HNSW entrega as linhas já ordenadas por distância (com
    // poucas linhas o planejador prefere o índice de faq_id + ordenação, o que também é correto).
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_sort = off`);
      await tx.execute(sql`set local enable_seqscan = off`);
      return tx.execute(sql`explain select id from knowledge_chunks
        where workspace_id = ${a.id}::uuid and faq_id in (${faq.id}::uuid) and embedding_model = ${model}
        order by embedding <=> ${JSON.stringify(vec(0))}::vector limit 20`);
    });
    expect(JSON.stringify(plan)).toContain("Index Scan using knowledge_chunks_embedding_hnsw_idx");
  }, 30_000);
});
