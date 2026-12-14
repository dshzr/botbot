import { scoped } from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import { describe, expect, it } from "vitest";
import { markSourceFailed } from "../src/worker.ts";
import { makeFaq, useWorkerEnv } from "./helpers.ts";

const t = useTestDb();
const env = useWorkerEnv(() => t.db());

describe("markSourceFailed (M9)", () => {
  async function setup(status: "processando" | "pronto") {
    const db = t.db();
    const ws = await makeWorkspace(db);
    const faq = await makeFaq(db, ws.id);
    const s = scoped(db, ws.id);
    const source = await s.knowledgeSources.insert({
      faqId: faq.id,
      kind: "url",
      title: "x",
      status,
    });
    const job = (attemptsMade: number) => ({
      name: "index-source",
      data: { workspaceId: ws.id, sourceId: source.id },
      attemptsMade,
      opts: { attempts: 3 },
    });
    return { s, source, job };
  }

  it("última tentativa esgotada: fonte processando vira erro com mensagem genérica", async () => {
    const { s, source, job } = await setup("processando");
    await markSourceFailed(env.deps(), job(2));
    expect((await s.knowledgeSources.get(source.id))?.status).toBe("processando");
    await markSourceFailed(env.deps(), job(3));
    const row = await s.knowledgeSources.get(source.id);
    expect(row?.status).toBe("erro");
    expect(row?.error).toBe(
      "Não consegui processar esta fonte por um erro inesperado. Tente de novo.",
    );
  });

  it("fonte que já terminou não é alterada", async () => {
    const { s, source, job } = await setup("pronto");
    await markSourceFailed(env.deps(), job(3));
    expect((await s.knowledgeSources.get(source.id))?.status).toBe("pronto");
  });
});
