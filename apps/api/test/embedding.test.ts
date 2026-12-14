import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import { createEmbedder, type Embedder, EmbeddingError } from "@botbot/knowledge";
import type { KnowledgeJob } from "@botbot/queue";
import type { InjectOptions } from "fastify";
import { describe, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

let failWith: EmbeddingError | null = null;
const seen: { providerId: string | null; model: string }[] = [];
let failQueue = false;
const queued: KnowledgeJob[] = [];

const s = useTestServer(
  {},
  {
    enqueue: async (job) => {
      if (failQueue) throw new Error("fila fora do ar");
      queued.push(job);
    },
    embedderFor: async (_ws, candidate) => {
      if (candidate) seen.push(candidate);
      if (failWith) {
        const err = failWith;
        return {
          model: candidate?.model ?? "x",
          embed: async () => {
            throw err;
          },
        } satisfies Embedder;
      }
      return createEmbedder(
        {
          kind: "provider",
          provider: { id: "p", workspaceId: "w", kind: "fake", baseUrl: null, secret: null },
          model: candidate?.model ?? "bge-m3",
        },
        { nodeEnv: "test", ollamaUrl: "http://127.0.0.1:1/v1" },
      );
    },
  },
);
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);
const get = async () => (await req({ method: "GET", url: "/api/workspace/embedding" })).json();
const put = (payload: Record<string, unknown>) =>
  req({ method: "PUT", url: "/api/workspace/embedding", payload });

describe("/api/workspace/embedding", () => {
  it("exige sessão", async () => {
    const res = await s.app().inject({ method: "GET", url: "/api/workspace/embedding" });
    expect(res.statusCode).toBe(401);
  });

  it("padrão: Ollama local com bge-m3 e contagem do status", async () => {
    expect(await get()).toEqual({
      target: "ollama-local",
      model: "bge-m3",
      status: { total: 0, pronto: 0, erro: 0, pendente: 0 },
    });
    const sc = scoped(s.db(), o.workspaceId());
    const faq = await sc.faqs.insert({ name: "F" });
    await sc.knowledgeSources.insert({ faqId: faq.id, kind: "url", title: "a", status: "pronto" });
    await sc.knowledgeSources.insert({ faqId: faq.id, kind: "url", title: "b", status: "erro" });
    await sc.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "c",
      status: "processando",
    });
    const entry = await sc.faqEntries.insert({ faqId: faq.id, question: "q", answer: "a" });
    await sc.faqEntries.insert({ faqId: faq.id, question: "q2", answer: "a" });
    const [vec] = await createEmbedder(
      {
        kind: "provider",
        provider: { id: "p", workspaceId: "w", kind: "fake", baseUrl: null, secret: null },
        model: "bge-m3",
      },
      { nodeEnv: "test", ollamaUrl: "http://x" },
    ).embed(["q"]);
    await sc.knowledgeChunks.replaceForEntry(entry.id, {
      text: "q",
      title: null,
      page: null,
      tokens: 1,
      embedding: vec ?? null,
      embeddingModel: "bge-m3",
    });
    expect((await get()).status).toEqual({ total: 5, pronto: 2, erro: 1, pendente: 2 });
  });

  it("PUT com embedder bom muda o modelo e enfileira reindex-workspace", async () => {
    queued.length = 0;
    const res = await put({ providerId: null, model: "outro-modelo" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      target: "ollama-local",
      model: "outro-modelo",
      reindexing: true,
    });
    expect(seen.at(-1)).toEqual({ providerId: null, model: "outro-modelo" });
    expect((await get()).model).toBe("outro-modelo");
    expect(queued).toEqual([{ name: "reindex-workspace", data: { workspaceId: o.workspaceId() } }]);
  });

  it("PUT igual ao atual não reindexa", async () => {
    queued.length = 0;
    const res = await put({ providerId: null, model: "outro-modelo" });
    expect(res.statusCode).toBe(200);
    expect(res.json().reindexing).toBe(false);
    expect(queued).toEqual([]);
  });

  it("embedder que falha → 400 com o código e nada muda", async () => {
    queued.length = 0;
    failWith = new EmbeddingError("indisponivel", "fora do ar");
    try {
      const res = await put({ providerId: null, model: "quebrado" });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: "indisponivel" });
    } finally {
      failWith = null;
    }
    expect((await get()).model).toBe("outro-modelo");
    expect(queued).toEqual([]);
  });

  it("código dimensao_errada também volta no 400", async () => {
    failWith = new EmbeddingError("dimensao_errada", "dimensão");
    try {
      expect((await put({ providerId: null, model: "m" })).json().error).toBe("dimensao_errada");
    } finally {
      failWith = null;
    }
  });

  it("provedor de outro workspace → 404 antes de testar o embedder", async () => {
    const other = await makeWorkspace(s.db(), "Outro");
    const foreign = await scoped(s.db(), other.id).providers.insert({
      kind: "fake",
      name: "Alheio",
      baseUrl: null,
      secretEnc: null,
    });
    seen.length = 0;
    for (const providerId of [foreign.id, "019e0000-0000-7000-8000-000000000000"]) {
      const res = await put({ providerId, model: "m" });
      expect(res.statusCode).toBe(404);
    }
    expect((await put({ providerId: "nao-uuid", model: "m" })).statusCode).toBe(400);
    expect(seen).toEqual([]);
    expect((await get()).target).toBe("ollama-local");
  });

  it("provedor do workspace vira o alvo", async () => {
    const created = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "fake", name: "Fake" },
    });
    const res = await put({ providerId: created.json().id, model: "m2" });
    expect(res.statusCode).toBe(200);
    expect((await get()).target).toBe(created.json().id);
  });

  it("fila fora do ar → 503 e a configuração volta ao que era", async () => {
    const before = await get();
    failQueue = true;
    try {
      const res = await put({ providerId: null, model: "sem-fila" });
      expect(res.statusCode).toBe(503);
    } finally {
      failQueue = false;
    }
    expect(await get()).toMatchObject({ target: before.target, model: before.model });
  });

  it("corpo inválido → 400", async () => {
    expect((await put({ model: "" })).statusCode).toBe(400);
    expect((await put({ providerId: null })).statusCode).toBe(400);
  });
});

describe("PUT /api/attendants/:id e faqIds", () => {
  it("faqIds de outro workspace, inexistente ou não UUID → 400 faq_invalido", async () => {
    const other = await makeWorkspace(s.db(), "Outro3");
    const foreignFaq = await scoped(s.db(), other.id).faqs.insert({ name: "Alheio" });
    const own = await scoped(s.db(), o.workspaceId()).faqs.insert({ name: "Meu" });
    const created = (
      await req({ method: "POST", url: "/api/attendants", payload: { name: "A" } })
    ).json();
    const withIds = (ids: string[]) => {
      const config = structuredClone(created.config);
      config.knowledge.faqIds = ids;
      return req({ method: "PUT", url: `/api/attendants/${created.id}`, payload: { config } });
    };
    for (const ids of [
      [foreignFaq.id],
      [own.id, foreignFaq.id],
      ["019e0000-0000-7000-8000-000000000000"],
      ["x"],
    ]) {
      const res = await withIds(ids);
      expect(res.statusCode, ids.join()).toBe(400);
      expect(res.json()).toEqual({ error: "faq_invalido" });
    }
    const versions = (
      await req({ method: "GET", url: `/api/attendants/${created.id}/versions` })
    ).json();
    expect(versions).toHaveLength(1);
    const ok = await withIds([own.id, own.id]);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().config.knowledge.faqIds).toContain(own.id);
  });
});

describe("status após trocar o modelo, retry e provedor em uso", () => {
  it("workspace só com fontes: logo após o PUT já há pendente (não é 'tudo pronto')", async () => {
    const sc = scoped(s.db(), o.workspaceId());
    const faq = await sc.faqs.insert({ name: "Só fontes" });
    const src = await sc.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "x",
      status: "pronto",
    });
    const current = (await get()).model;
    await sc.knowledgeChunks.replaceForSource(src.id, [
      { text: "t", title: null, page: null, tokens: 1, embedding: null, embeddingModel: current },
    ]);
    const before = (await get()).status;
    const res = await put({ providerId: null, model: `${current}-v2` });
    expect(res.statusCode).toBe(200);
    expect((await sc.knowledgeSources.get(src.id))?.status).toBe("na_fila");
    expect((await get()).status.pendente).toBeGreaterThan(before.pendente);
  });

  it("fonte pronta com pedaço de outro modelo conta como pendente", async () => {
    const sc = scoped(s.db(), o.workspaceId());
    const faq = await sc.faqs.insert({ name: "Antigo" });
    const src = await sc.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "antigo",
      status: "pronto",
    });
    await sc.knowledgeChunks.replaceForSource(src.id, [
      {
        text: "t",
        title: null,
        page: null,
        tokens: 1,
        embedding: null,
        embeddingModel: "modelo-velho",
      },
    ]);
    const a = (await get()).status;
    await sc.knowledgeChunks.replaceForSource(src.id, [
      {
        text: "t",
        title: null,
        page: null,
        tokens: 1,
        embedding: null,
        embeddingModel: (await get()).model,
      },
    ]);
    const b = (await get()).status;
    expect(a.pendente).toBe(b.pendente + 1);
  });

  it("PUT com a fila fora do ar devolve as fontes a 'pronto'", async () => {
    const sc = scoped(s.db(), o.workspaceId());
    const faq = await sc.faqs.insert({ name: "Rollback" });
    const src = await sc.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "r",
      status: "pronto",
    });
    failQueue = true;
    try {
      expect((await put({ providerId: null, model: "sem-fila-2" })).statusCode).toBe(503);
    } finally {
      failQueue = false;
    }
    expect((await sc.knowledgeSources.get(src.id))?.status).toBe("pronto");
  });

  it("entrada sem vetor (indexação falhou) conta como erro; POST /retry enfileira só o pendente", async () => {
    const sc = scoped(s.db(), o.workspaceId());
    const faq = await sc.faqs.insert({ name: "Entradas" });
    const entry = await sc.faqEntries.insert({ faqId: faq.id, question: "q", answer: "a" });
    await sc.knowledgeChunks.replaceForEntry(entry.id, {
      text: "q a",
      title: "q",
      page: null,
      tokens: 1,
      embedding: null,
      embeddingModel: null,
    });
    const before = (await get()).status;
    expect(before.erro).toBeGreaterThan(0);
    queued.length = 0;
    const res = await req({ method: "POST", url: "/api/workspace/embedding/retry" });
    expect(res.statusCode).toBe(202);
    expect(queued).toEqual([
      { name: "reindex-workspace", data: { workspaceId: o.workspaceId(), onlyPending: true } },
    ]);
    failQueue = true;
    try {
      expect(
        (await req({ method: "POST", url: "/api/workspace/embedding/retry" })).statusCode,
      ).toBe(503);
    } finally {
      failQueue = false;
    }
  });

  it("apagar o provedor de embeddings → 409 provider_em_uso; livre de uso apaga", async () => {
    const mk = async (name: string) =>
      (await req({ method: "POST", url: "/api/providers", payload: { kind: "fake", name } })).json()
        .id as string;
    const used = await mk("Em uso");
    const free = await mk("Livre");
    expect((await put({ providerId: used, model: "m-uso" })).statusCode).toBe(200);
    const res = await req({ method: "DELETE", url: `/api/providers/${used}` });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "provider_em_uso" });
    expect((await req({ method: "GET", url: `/api/providers/${used}` })).statusCode).toBe(200);
    expect((await req({ method: "DELETE", url: `/api/providers/${free}` })).statusCode).toBe(204);
    // Voltando ao Ollama local, o provedor pode ser apagado.
    expect((await put({ providerId: null, model: "bge-m3" })).statusCode).toBe(200);
    expect((await req({ method: "DELETE", url: `/api/providers/${used}` })).statusCode).toBe(204);
  });
});
