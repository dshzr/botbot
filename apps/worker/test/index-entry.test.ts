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
