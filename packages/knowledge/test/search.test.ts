import { scoped } from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import { describe, expect, it, vi } from "vitest";
import { createEmbedder, type Embedder } from "../src/embedder.ts";
import { searchKnowledge } from "../src/search.ts";

const t = useTestDb();
const embedder = createEmbedder(
  {
    kind: "provider",
    provider: { id: "p", workspaceId: "w", kind: "fake", baseUrl: null, secret: null },
    model: "f1",
  },
  { nodeEnv: "test", ollamaUrl: "http://127.0.0.1:1/v1" },
);

async function seed() {
  const db = t.db();
  const ws = await makeWorkspace(db, "A");
  const other = await makeWorkspace(db, "B");
  const s = scoped(db, ws.id);
  const faq = await s.faqs.insert({ name: "Geral" });
  const src = await s.knowledgeSources.insert({ faqId: faq.id, kind: "url", title: "Site" });
  const texts = [
    "horário de atendimento é das 8h às 18h",
    "aceitamos Pix e cartão",
    "entregamos em todo o Brasil",
  ];
  const embeddings = await embedder.embed(texts);
  await s.knowledgeChunks.replaceForSource(
    src.id,
    texts.map((text, i) => ({
      text,
      title: null,
      page: null,
      tokens: 10,
      embedding: embeddings[i] ?? null,
      embeddingModel: embedder.model,
    })),
  );
  return { db, ws, other, faq };
}

describe("searchKnowledge", () => {
  it("encontra o trecho pelo sentido e pelas palavras", async () => {
    const { db, ws, faq } = await seed();
    const deps = { db, workspaceId: ws.id, embedder };
    const [hit] = await searchKnowledge(deps, {
      faqIds: [faq.id],
      query: "horário de atendimento",
    });
    expect(hit?.text).toContain("8h às 18h");
    const [pix] = await searchKnowledge(deps, { faqIds: [faq.id], query: "Pix" });
    expect(pix?.text).toContain("Pix");
  });

  it("corta resultados abaixo de minScore", async () => {
    const { db, ws, faq } = await seed();
    const deps = { db, workspaceId: ws.id, embedder };
    const all = await searchKnowledge(deps, {
      faqIds: [faq.id],
      query: "Pix",
      minScore: 0,
      minSimilarity: -1,
    });
    expect(all.length).toBeGreaterThan(1);
    const cut = await searchKnowledge(deps, {
      faqIds: [faq.id],
      query: "Pix",
      minScore: 0.02,
      minSimilarity: -1,
    });
    expect(cut.every((h) => h.score >= 0.02)).toBe(true);
    expect(cut.length).toBeLessThan(all.length);
  });

  it("respeita limit", async () => {
    const { db, ws, faq } = await seed();
    const hits = await searchKnowledge(
      { db, workspaceId: ws.id, embedder },
      { faqIds: [faq.id], query: "Pix", minScore: 0, minSimilarity: -1, limit: 2 },
    );
    expect(hits).toHaveLength(2);
  });

  it("FAQ de outro workspace nunca aparece", async () => {
    const { db, other, faq } = await seed();
    const hits = await searchKnowledge(
      { db, workspaceId: other.id, embedder },
      { faqIds: [faq.id], query: "Pix", minScore: 0, minSimilarity: -1 },
    );
    expect(hits).toEqual([]);
  });

  it("faqIds vazio ou consulta vazia devolve [] sem embedar", async () => {
    const { db, ws, faq } = await seed();
    const spy: Embedder = { model: "f1", embed: vi.fn(async () => [[]]) };
    const deps = { db, workspaceId: ws.id, embedder: spy };
    expect(await searchKnowledge(deps, { faqIds: [], query: "Pix" })).toEqual([]);
    expect(await searchKnowledge(deps, { faqIds: [faq.id], query: "   " })).toEqual([]);
    expect(spy.embed).not.toHaveBeenCalled();
  });

  it("com os padrões, acha pelo vetor mesmo sem palavra em comum e descarta o que está longe", async () => {
    const db = t.db();
    const ws = await makeWorkspace(db, "C");
    const s = scoped(db, ws.id);
    const faq = await s.faqs.insert({ name: "Geral" });
    const src = await s.knowledgeSources.insert({ faqId: faq.id, kind: "url", title: "Site" });
    const vec = (...hot: number[]) => {
      const v = new Array<number>(1024).fill(0);
      for (const i of hot) v[i] = 1;
      return v;
    };
    const mk = (text: string, embedding: number[]) => ({
      text,
      title: null,
      page: null,
      tokens: 8,
      embedding,
      embeddingModel: "stub",
    });
    await s.knowledgeChunks.replaceForSource(src.id, [
      mk("expediente das 8h às 18h", vec(0, 1)),
      mk("entregamos em todo o Brasil", vec(500)),
    ]);
    // cosseno 0,816 com o primeiro (acima do padrão 0,55) e 0 com o segundo; nenhuma palavra da pergunta aparece nos textos
    const stub: Embedder = { model: "stub", embed: async () => [vec(0, 1, 2)] };
    const hits = await searchKnowledge(
      { db, workspaceId: ws.id, embedder: stub },
      { faqIds: [faq.id], query: "que horas vocês abrem" },
    );
    expect(hits.map((h) => h.text)).toEqual(["expediente das 8h às 18h"]);
  });
});
