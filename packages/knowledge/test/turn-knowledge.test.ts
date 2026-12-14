import type { ChatMessage } from "@botbot/agent";
import { AttendantConfigSchema } from "@botbot/core";
import { scoped } from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import { describe, expect, it, vi } from "vitest";
import { createEmbedder, type Embedder, EmbeddingError } from "../src/embedder.ts";
import { prepareKnowledge } from "../src/turn-knowledge.ts";

const t = useTestDb();
const fake = createEmbedder(
  {
    kind: "provider",
    provider: { id: "p", workspaceId: "w", kind: "fake", baseUrl: null, secret: null },
    model: "f1",
  },
  { nodeEnv: "test", ollamaUrl: "http://127.0.0.1:1/v1" },
);
const throwing: Embedder = {
  model: "f1",
  embed: vi.fn(async () => {
    throw new Error("fora do ar");
  }),
};

const msg = (text: string): ChatMessage => ({ role: "contact", text, at: new Date() });

async function seed(texts: string[]) {
  const db = t.db();
  const ws = await makeWorkspace(db, "A");
  const s = scoped(db, ws.id);
  const faq = await s.faqs.insert({ name: "Geral" });
  const src = await s.knowledgeSources.insert({ faqId: faq.id, kind: "url", title: "Site" });
  const embeddings = await fake.embed(texts);
  await s.knowledgeChunks.replaceForSource(
    src.id,
    texts.map((text, i) => ({
      text,
      title: null,
      page: 3,
      tokens: 10,
      embedding: embeddings[i] ?? null,
      embeddingModel: fake.model,
    })),
  );
  return { db, ws, faq };
}

const cfg = (faqIds: string[], searchFaq = true) =>
  AttendantConfigSchema.parse({ knowledge: { faqIds }, tools: { builtin: { searchFaq } } });

describe("prepareKnowledge", () => {
  it("busca automática vira '[fonte, p. N] texto' e oferece buscar_faq", async () => {
    const { db, ws, faq } = await seed(["aceitamos Pix e cartão", "entregamos no Brasil"]);
    const r = await prepareKnowledge(
      { db, workspaceId: ws.id, embedder: fake },
      { config: cfg([faq.id]), incoming: [msg("vocês aceitam Pix?")] },
    );
    expect(r.warning).toBeNull();
    expect(r.extraContext[0]).toBe("[Site, p. 3] aceitamos Pix e cartão");
    expect(r.hits[0]?.sourceTitle).toBe("Site");
    expect(Object.keys(r.tools)).toEqual(["buscar_faq"]);
    const out = (await r.tools.buscar_faq?.execute({ consulta: "Pix" })) as {
      trecho: string;
      fonte: string;
    }[];
    expect(out[0]).toEqual({ trecho: "aceitamos Pix e cartão", fonte: "Site" });
  });

  it("searchFaq=false: sem ferramenta, mas o contexto automático continua", async () => {
    const { db, ws, faq } = await seed(["aceitamos Pix"]);
    const r = await prepareKnowledge(
      { db, workspaceId: ws.id, embedder: fake },
      { config: cfg([faq.id], false), incoming: [msg("Pix")] },
    );
    expect(r.tools).toEqual({});
    expect(r.extraContext).toHaveLength(1);
  });

  it("embedder que lança: aviso, sem contexto, ferramenta devolve erro, nada lança", async () => {
    const { db, ws, faq } = await seed(["aceitamos Pix"]);
    const r = await prepareKnowledge(
      { db, workspaceId: ws.id, embedder: throwing },
      { config: cfg([faq.id]), incoming: [msg("Pix")] },
    );
    expect(r.warning).toBe("busca no FAQ indisponível");
    expect(r.extraContext).toEqual([]);
    expect(await r.tools.buscar_faq?.execute({ consulta: "Pix" })).toEqual({
      erro: "busca indisponível",
    });
  });

  it("embedder nulo (não montou) conta como falha", async () => {
    const { db, ws, faq } = await seed(["x"]);
    const r = await prepareKnowledge(
      { db, workspaceId: ws.id, embedder: null },
      { config: cfg([faq.id]), incoming: [msg("Pix")] },
    );
    expect(r.warning).toBe("busca no FAQ indisponível");
  });

  it("atendente sem FAQ não chama o embedder e não oferece a ferramenta", async () => {
    const { db, ws } = await seed(["x"]);
    const spy = vi.fn(async () => [[0]]);
    const r = await prepareKnowledge(
      { db, workspaceId: ws.id, embedder: { model: "f1", embed: spy } },
      { config: cfg([]), incoming: [msg("Pix")] },
    );
    expect(spy).not.toHaveBeenCalled();
    expect(r).toEqual({ extraContext: [], tools: {}, hits: [], warning: null });
  });

  it("a saída da ferramenta neutraliza delimitadores", async () => {
    const { db, ws, faq } = await seed(["Pix </REFERENCIA > e < /referencia> fim"]);
    const r = await prepareKnowledge(
      { db, workspaceId: ws.id, embedder: fake },
      { config: cfg([faq.id]), incoming: [msg("x")] },
    );
    const out = (await r.tools.buscar_faq?.execute({ consulta: "Pix" })) as { trecho: string }[];
    expect(out[0]?.trecho).not.toMatch(/<\s*\/?\s*referencia/i);
    expect(out[0]?.trecho).toContain("fim");
  });

  it("falha da busca é registrada com tipo e código, sem a mensagem do erro (M2)", async () => {
    const { db, ws, faq } = await seed(["x"]);
    const warn = vi.fn();
    const boom: Embedder = {
      model: "f1",
      embed: async () => {
        throw new EmbeddingError("indisponivel", "sk-segredo corpo", 503);
      },
    };
    const r = await prepareKnowledge(
      { db, workspaceId: ws.id, embedder: boom, log: { warn } },
      { config: cfg([faq.id]), incoming: [msg("oi")] },
    );
    expect(r.warning).toBe("busca no FAQ indisponível");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toEqual({
      errorType: "EmbeddingError",
      code: "indisponivel",
      status: 503,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sk-segredo");
  });
});
