import { eq, knowledgeChunks, scoped } from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import { EmbeddingError } from "@botbot/knowledge";
import { enqueueKnowledge } from "@botbot/queue";
import { UnrecoverableError } from "bullmq";
import { describe, expect, it } from "vitest";
import { indexEntry } from "../src/jobs/index-entry.ts";
import { reindexWorkspace } from "../src/jobs/reindex-workspace.ts";
import { makeFaq, useWorkerEnv } from "./helpers.ts";

const t = useTestDb();
const env = useWorkerEnv(() => t.db());

async function setup() {
  const db = t.db();
  const ws = await makeWorkspace(db);
  const faq = await makeFaq(db, ws.id);
  const s = scoped(db, ws.id);
  const entry = await s.faqEntries.insert({
    faqId: faq.id,
    question: "Qual o horário?",
    variations: ["Que horas abre?"],
    answer: "Das 9h às 18h.",
  });
  return { db, ws, faq, s, entry, data: { workspaceId: ws.id, entryId: entry.id } };
}

const chunksOf = (db: ReturnType<typeof t.db>, entryId: string) =>
  db.select().from(knowledgeChunks).where(eq(knowledgeChunks.entryId, entryId));

describe("index-entry", () => {
  it("entrada manual vira exatamente um pedaço; reindexar mantém um só", async () => {
    const { db, s, entry, data } = await setup();
    await indexEntry(env.deps(), data);
    await indexEntry(env.deps(), data);
    const chunks = await chunksOf(db, entry.id);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe(
      "Pergunta: Qual o horário?\nTambém perguntam: Que horas abre?\nResposta: Das 9h às 18h.",
    );
    expect(chunks[0]?.sourceId).toBeNull();
    expect(chunks[0]?.embedding).toHaveLength(1024);

    await s.faqEntries.update(entry.id, { answer: "Das 8h às 17h." });
    await indexEntry(env.deps(), data);
    const after = await chunksOf(db, entry.id);
    expect(after).toHaveLength(1);
    expect(after[0]?.text).toContain("8h às 17h");
  });

  it("entrada apagada: termina sem erro e sem pedaço", async () => {
    const { db, s, entry, data } = await setup();
    await s.faqEntries.remove(entry.id);
    await expect(indexEntry(env.deps(), data)).resolves.toBeUndefined();
    expect(await chunksOf(db, entry.id)).toHaveLength(0);
  });

  it("erro permanente não deve ser repetido; transitório é relançado", async () => {
    const { data } = await setup();
    const failing = (code: "dimensao_errada" | "indisponivel") =>
      env.deps({
        embedderFor: async () => ({
          model: "x",
          embed: async () => {
            throw new EmbeddingError(code, code);
          },
        }),
      });
    await expect(indexEntry(failing("dimensao_errada"), data)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    await expect(indexEntry(failing("indisponivel"), data)).rejects.toBeInstanceOf(EmbeddingError);
  });
});

describe("index-entry: edição durante o job e falha final", () => {
  const vec = (texts: string[]) => texts.map(() => new Array<number>(1024).fill(0.1));

  it("edição enquanto o job embute: no fim o pedaço tem o texto novo (I1)", async () => {
    const { db, s, entry, data } = await setup();
    let first = true;
    const deps = env.deps({
      embedderFor: async () => ({
        model: "m",
        embed: async (texts) => {
          if (first) {
            first = false;
            // O pedido de reindexar seria ignorado pela fila (job ativo): a edição só está no banco.
            await s.faqEntries.update(entry.id, { answer: "Resposta nova." });
          }
          return vec(texts);
        },
      }),
    });
    await indexEntry(deps, data);
    const chunks = await chunksOf(db, entry.id);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toContain("Resposta nova.");
  });

  it("troca de modelo durante o job: termina com o modelo novo (I1)", async () => {
    const { db, entry, data } = await setup();
    let calls = 0;
    const deps = env.deps({
      embedderFor: async () => {
        calls++;
        return { model: calls === 1 ? "m1" : "m2", embed: async (texts) => vec(texts) };
      },
    });
    await indexEntry(deps, data);
    expect((await chunksOf(db, entry.id))[0]?.embeddingModel).toBe("m2");
  });

  it("falha final: grava o pedaço sem vetor (achável por texto) e o status conta erro (I3)", async () => {
    const { db, s, ws, entry, data } = await setup();
    const failing = env.deps({
      embedderFor: async () => ({
        model: "x",
        embed: async () => {
          throw new EmbeddingError("indisponivel", "fora", 503);
        },
      }),
    });
    // Antes da última tentativa só relança, sem tocar no banco.
    await expect(indexEntry(failing, data, { final: false })).rejects.toBeInstanceOf(
      EmbeddingError,
    );
    expect(await chunksOf(db, entry.id)).toHaveLength(0);

    await expect(indexEntry(failing, data, { final: true })).rejects.toBeInstanceOf(EmbeddingError);
    const [chunk] = await chunksOf(db, entry.id);
    expect(chunk?.embedding).toBeNull();
    expect(chunk?.embeddingModel).toBeNull();
    expect((await s.knowledge.indexStatus("bge-m3")).entries).toMatchObject({
      failed: 1,
      indexed: 0,
    });

    // A busca textual ainda acha a entrada.
    const hits = await s.knowledge.hybridSearch({
      faqIds: [entry.faqId],
      embedding: new Array<number>(1024).fill(0.1),
      embeddingModel: "bge-m3",
      text: "horário",
      limit: 5,
    });
    expect(hits.map((h) => h.chunkId)).toContain(chunk?.id);

    // Repetir com o serviço de volta troca o pedaço e zera o erro.
    await indexEntry(env.deps(), data);
    expect((await s.knowledge.indexStatus("bge-m3")).entries).toMatchObject({
      failed: 0,
      indexed: 1,
    });
    void ws;
  });

  it("reindex-workspace com onlyPending só enfileira o que falta", async () => {
    const { ws, faq, s, entry } = await setup();
    const done = await s.faqEntries.insert({ faqId: faq.id, question: "Outra?", answer: "Sim" });
    await indexEntry(env.deps(), { workspaceId: ws.id, entryId: done.id });
    const ready = await s.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "ok",
      status: "pronto",
    });
    const broken = await s.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "ruim",
      status: "erro",
    });
    const q = env.queue();
    await q.pause();
    try {
      await reindexWorkspace(env.deps(), { workspaceId: ws.id, onlyPending: true });
      const ids = (await q.getJobs(["paused", "waiting"])).map((j) => j.id).sort();
      expect(ids).toEqual([`index-entry-${entry.id}`, `index-source-${broken.id}`].sort());
      expect(ids).not.toContain(`index-source-${ready.id}`);
    } finally {
      await q.obliterate({ force: true });
      await q.resume();
    }
  });
});

describe("fila", () => {
  it("jobId determinístico: a mesma fonte não duplica job; reindex-workspace enfileira tudo", async () => {
    const { db, ws, faq, s, entry } = await setup();
    const source = await s.knowledgeSources.insert({ faqId: faq.id, kind: "file", title: "a" });
    const q = env.queue();
    await q.pause();
    const job = {
      name: "index-source",
      data: { workspaceId: ws.id, sourceId: source.id },
    } as const;
    await enqueueKnowledge(q, job);
    await enqueueKnowledge(q, job);
    expect((await q.getJobCounts("paused", "waiting")).paused).toBe(1);

    await reindexWorkspace(env.deps(), { workspaceId: ws.id });
    const names = (await q.getJobs(["paused", "waiting"])).map((j) => `${j.name}:${j.id}`).sort();
    expect(names).toEqual(
      [`index-entry:index-entry-${entry.id}`, `index-source:index-source-${source.id}`].sort(),
    );
    const job1 = await q.getJob(`index-source-${source.id}`);
    expect(job1?.opts).toMatchObject({
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
    });
    expect((await s.knowledgeSources.get(source.id))?.status).toBe("na_fila");
    void db;
    await q.resume();
  });
});
