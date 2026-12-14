import { eq, knowledgeChunks, scoped } from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import { EmbeddingError } from "@botbot/knowledge";
import { enqueueKnowledge } from "@botbot/queue";
import { describe, expect, it } from "vitest";
import { indexSource } from "../src/jobs/index-source.ts";
import { startWorker } from "../src/worker.ts";
import { fixture, makeFaq, useWorkerEnv, valkeyUrl } from "./helpers.ts";

const t = useTestDb();
const env = useWorkerEnv(() => t.db());

async function setup(file?: { name: string; mediaType: string; bytes?: Uint8Array }) {
  const db = t.db();
  const ws = await makeWorkspace(db);
  const faq = await makeFaq(db, ws.id);
  const s = scoped(db, ws.id);
  const key = `${ws.id}/${faq.id}/arquivo-1`;
  if (file) await env.files().put(key, file.bytes ?? (await fixture(file.name)), file.mediaType);
  const source = await s.knowledgeSources.insert({
    faqId: faq.id,
    kind: "file",
    title: file?.name ?? "x",
    fileKey: key,
    mediaType: file?.mediaType ?? null,
  });
  return { db, ws, faq, s, source, data: { workspaceId: ws.id, sourceId: source.id } };
}

const chunksOf = (db: ReturnType<typeof t.db>, sourceId: string) =>
  db
    .select()
    .from(knowledgeChunks)
    .where(eq(knowledgeChunks.sourceId, sourceId))
    .orderBy(knowledgeChunks.ord);

describe("index-source", () => {
  it("PDF de 2 páginas vira fonte pronta com pedaços e página (pela fila real)", async () => {
    const { db, s, source, data } = await setup({
      name: "dois-paginas.pdf",
      mediaType: "application/pdf",
    });
    const worker = startWorker(env.deps(), valkeyUrl(), env.queueName);
    try {
      await enqueueKnowledge(env.queue(), { name: "index-source", data });
      await expect
        .poll(async () => (await s.knowledgeSources.get(source.id))?.status, { timeout: 15_000 })
        .toBe("pronto");
    } finally {
      await worker.close();
    }
    const row = await s.knowledgeSources.get(source.id);
    expect(row?.chunkCount).toBeGreaterThan(0);
    expect(row?.indexedAt).not.toBeNull();
    expect(row?.error).toBeNull();
    const chunks = await chunksOf(db, source.id);
    expect(chunks.map((c) => c.page)).toEqual([1, 2]);
    expect(chunks[0]?.embeddingModel).toBe("bge-m3");
    expect(chunks[0]?.embedding).toHaveLength(1024);
    expect(chunks[0]?.text).toContain("Horario de funcionamento");
  });

  it("PDF escaneado vira erro com o motivo, nunca pronto com zero pedaços", async () => {
    const { db, s, source, data } = await setup({
      name: "so-imagem.pdf",
      mediaType: "application/pdf",
    });
    await indexSource(env.deps(), data, { final: false });
    const row = await s.knowledgeSources.get(source.id);
    expect(row?.status).toBe("erro");
    expect(row?.error).toBe("Não achei texto neste arquivo (parece uma imagem escaneada)");
    expect(await chunksOf(db, source.id)).toHaveLength(0);
  });

  it("embeddings fora do ar: tenta de novo antes da última e vira erro legível na última", async () => {
    const { s, source, data } = await setup({ name: "guia.md", mediaType: "text/markdown" });
    const deps = env.deps({
      embedderFor: async () => ({
        model: "x",
        embed: async () => {
          throw new EmbeddingError("indisponivel", "fora", 503);
        },
      }),
    });
    await expect(indexSource(deps, data, { final: false })).rejects.toThrow("fora");
    expect((await s.knowledgeSources.get(source.id))?.status).toBe("processando");

    await indexSource(deps, data, { final: true });
    const row = await s.knowledgeSources.get(source.id);
    expect(row?.status).toBe("erro");
    expect(row?.error).toBe(
      "O serviço de embeddings não respondeu. Confira o endereço, a chave e o modelo.",
    );
  });

  it("o log traz o código e o status HTTP do erro de embeddings, sem corpo nem chave", async () => {
    const { data } = await setup({ name: "guia.md", mediaType: "text/markdown" });
    const before = env.logs.length;
    await indexSource(
      env.deps({
        embedderFor: async () => ({
          model: "x",
          embed: async () => {
            throw new EmbeddingError("indisponivel", "sk-segredo corpo da resposta", 401);
          },
        }),
      }),
      data,
      { final: true },
    );
    const text = env.logs.slice(before).join("");
    expect(text).toContain('"code":"indisponivel"');
    expect(text).toContain('"status":401');
    expect(text).not.toContain("sk-segredo");
  });

  it("erro permanente de embeddings não é relançado (sem retentativa inútil)", async () => {
    const { s, source, data } = await setup({ name: "guia.md", mediaType: "text/markdown" });
    await indexSource(
      env.deps({
        embedderFor: async () => ({
          model: "x",
          embed: async () => {
            throw new EmbeddingError("dimensao_errada", "d");
          },
        }),
      }),
      data,
      { final: false },
    );
    const row = await s.knowledgeSources.get(source.id);
    expect(row?.status).toBe("erro");
    expect(row?.error).toBe("O modelo de embeddings não devolve 1024 números por vetor.");
  });

  it("erro desconhecido (ex.: RangeError) vira erro genérico, sem relançar", async () => {
    const { s, source, data } = await setup({ name: "guia.md", mediaType: "text/markdown" });
    await indexSource(
      env.deps({
        embedderFor: async () => ({
          model: "x",
          embed: async () => {
            throw new RangeError("Maximum call stack size exceeded");
          },
        }),
      }),
      data,
      { final: false },
    );
    const row = await s.knowledgeSources.get(source.id);
    expect(row?.status).toBe("erro");
    expect(row?.error).toBe(
      "Não consegui processar esta fonte por um erro inesperado. Tente de novo.",
    );
  });

  it("fonte apagada antes do job rodar: termina sem erro e sem pedaço", async () => {
    const { db, s, source, data } = await setup({ name: "guia.md", mediaType: "text/markdown" });
    await s.knowledgeSources.remove(source.id);
    await expect(indexSource(env.deps(), data, { final: true })).resolves.toBeUndefined();
    expect(await chunksOf(db, source.id)).toHaveLength(0);
  });

  it("fonte apagada enquanto indexa: termina sem erro e não deixa pedaço órfão", async () => {
    const { db, s, source, data } = await setup({ name: "guia.md", mediaType: "text/markdown" });
    const deps = env.deps({
      embedderFor: async () => ({
        model: "x",
        embed: async (texts) => {
          await s.knowledgeSources.remove(source.id);
          return texts.map(() => new Array<number>(1024).fill(0.1));
        },
      }),
    });
    await expect(indexSource(deps, data, { final: true })).resolves.toBeUndefined();
    expect(await chunksOf(db, source.id)).toHaveLength(0);
    expect(await s.knowledgeSources.get(source.id)).toBeNull();
  });

  it("reindexar troca os pedaços antigos pelos novos", async () => {
    const { db, ws, faq, s, source, data } = await setup({
      name: "a.txt",
      mediaType: "text/plain",
      bytes: new TextEncoder().encode("Primeira versão do texto."),
    });
    await indexSource(env.deps(), data, { final: false });
    const first = await chunksOf(db, source.id);
    expect(first).toHaveLength(1);
    expect(first[0]?.text).toContain("Primeira versão");

    await env
      .files()
      .put(
        `${ws.id}/${faq.id}/arquivo-1`,
        new TextEncoder().encode("Segunda versão."),
        "text/plain",
      );
    await indexSource(env.deps(), data, { final: false });
    const second = await chunksOf(db, source.id);
    expect(second).toHaveLength(1);
    expect(second[0]?.text).toContain("Segunda versão");
    expect(second[0]?.id).not.toBe(first[0]?.id);
    expect((await s.knowledgeSources.get(source.id))?.chunkCount).toBe(1);
  });

  it("manda ao embedder o título na frente do texto, e grava o texto sem ele", async () => {
    const { db, source, data } = await setup({
      name: "a.md",
      mediaType: "text/markdown",
      bytes: new TextEncoder().encode("# Prazos\n\nRespondemos em um dia."),
    });
    const seen: string[] = [];
    await indexSource(
      env.deps({
        embedderFor: async () => ({
          model: "x",
          embed: async (texts) => {
            seen.push(...texts);
            return texts.map(() => new Array<number>(1024).fill(0.1));
          },
        }),
      }),
      data,
      { final: false },
    );
    expect(seen).toEqual(["Prazos\n\nRespondemos em um dia."]);
    const [c] = await chunksOf(db, source.id);
    expect(c?.title).toBe("Prazos");
  });

  it("arquivo ausente no armazenamento vira erro com motivo", async () => {
    const { s, source, data } = await setup();
    await indexSource(env.deps(), data, { final: false });
    const row = await s.knowledgeSources.get(source.id);
    expect(row?.status).toBe("erro");
    expect(row?.error).toBe("O arquivo original não foi encontrado. Envie-o de novo.");
  });

  it("fonte de URL usa o fetchImpl injetado", async () => {
    const db = t.db();
    const ws = await makeWorkspace(db);
    const faq = await makeFaq(db, ws.id);
    const s = scoped(db, ws.id);
    const source = await s.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "Site",
      url: "https://exemplo.com/loja",
    });
    const fetchImpl = (async () =>
      new Response("<html><body><h1>Loja</h1><p>Abrimos às 9h.</p></body></html>", {
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    await indexSource(
      env.deps({ fetchImpl }),
      { workspaceId: ws.id, sourceId: source.id },
      {
        final: false,
      },
    );
    expect((await s.knowledgeSources.get(source.id))?.status).toBe("pronto");
    expect((await chunksOf(db, source.id))[0]?.text).toContain("Abrimos às 9h.");
  });

  it("URL interna é recusada com o motivo", async () => {
    const db = t.db();
    const ws = await makeWorkspace(db);
    const faq = await makeFaq(db, ws.id);
    const s = scoped(db, ws.id);
    const source = await s.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "Interno",
      url: "http://127.0.0.1:9/x",
    });
    const { createGuardedFetch } = await import("@botbot/agent");
    await indexSource(
      env.deps({ fetchImpl: createGuardedFetch({ allowPrivate: false }) }),
      { workspaceId: ws.id, sourceId: source.id },
      { final: false },
    );
    expect((await s.knowledgeSources.get(source.id))?.error).toBe(
      "Este endereço não pode ser acessado (rede interna ou endereço inválido).",
    );
  });

  it("modelo trocado durante o job: no fim os pedaços estão no modelo novo (I1)", async () => {
    const { db, source, data } = await setup({ name: "guia.md", mediaType: "text/markdown" });
    let calls = 0;
    const vec = (texts: string[]) => texts.map(() => new Array<number>(1024).fill(0.1));
    const deps = env.deps({
      // 1ª resolução (início): m1; 2ª (checagem pós-gravação): já m2; 3ª (nova rodada): m2.
      embedderFor: async () => {
        calls++;
        const model = calls === 1 ? "m1" : "m2";
        return { model, embed: async (texts) => vec(texts) };
      },
    });
    await indexSource(deps, data, { final: true });
    const chunks = await chunksOf(db, source.id);
    expect(chunks.length).toBeGreaterThan(0);
    expect(new Set(chunks.map((c) => c.embeddingModel))).toEqual(new Set(["m2"]));
  });

  it("página sem texto tem mensagem própria (não fala de imagem escaneada) (M1)", async () => {
    const db = t.db();
    const ws = await makeWorkspace(db);
    const faq = await makeFaq(db, ws.id);
    const s = scoped(db, ws.id);
    const source = await s.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "spa.exemplo.com",
      url: "https://spa.exemplo.com/",
    });
    const fetchImpl = (async () =>
      new Response("<html><body><div id='root'></div></body></html>", {
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    await indexSource(
      env.deps({ fetchImpl }),
      { workspaceId: ws.id, sourceId: source.id },
      { final: false },
    );
    const row = await s.knowledgeSources.get(source.id);
    expect(row?.status).toBe("erro");
    expect(row?.error).toBe("Não achei texto nesta página (ela pode depender de JavaScript).");
  });

  it("URL: o <title> da página vira o título da fonte, se ainda for o host (M7)", async () => {
    const db = t.db();
    const ws = await makeWorkspace(db);
    const faq = await makeFaq(db, ws.id);
    const s = scoped(db, ws.id);
    const mk = (title: string) =>
      s.knowledgeSources.insert({
        faqId: faq.id,
        kind: "url",
        title,
        url: "https://loja.com.br/a",
      });
    const [auto, custom] = [await mk("loja.com.br"), await mk("Meu nome")];
    const fetchImpl = (async () =>
      new Response(
        "<html><head><title>Troca e devolução</title></head><body><p>Em 7 dias.</p></body></html>",
        {
          headers: { "content-type": "text/html" },
        },
      )) as unknown as typeof fetch;
    for (const src of [auto, custom]) {
      await indexSource(
        env.deps({ fetchImpl }),
        { workspaceId: ws.id, sourceId: src.id },
        { final: false },
      );
    }
    expect((await s.knowledgeSources.get(auto.id))?.title).toBe("Troca e devolução");
    expect((await s.knowledgeSources.get(custom.id))?.title).toBe("Meu nome");
  });
});
