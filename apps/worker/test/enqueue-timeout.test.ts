import { createKnowledgeQueue, EnqueueTimeoutError, enqueueKnowledge } from "@botbot/queue";
import { describe, expect, it } from "vitest";

const job = {
  name: "index-entry",
  data: {
    workspaceId: "019e0000-0000-7000-8000-000000000001",
    entryId: "019e0000-0000-7000-8000-000000000002",
  },
} as const;

describe("enqueueKnowledge: timeout (I4)", () => {
  it("add que nunca resolve vira EnqueueTimeoutError", async () => {
    const stuck = { add: () => new Promise<never>(() => {}) };
    await expect(enqueueKnowledge(stuck, job, 50)).rejects.toBeInstanceOf(EnqueueTimeoutError);
  });

  it("add que falha depois do timeout não gera rejeição não tratada", async () => {
    let fail: (e: Error) => void = () => {};
    const late = { add: () => new Promise<never>((_, rej) => (fail = rej)) };
    await expect(enqueueKnowledge(late, job, 20)).rejects.toBeInstanceOf(EnqueueTimeoutError);
    fail(new Error("tarde"));
    await new Promise((r) => setTimeout(r, 20));
  });

  it("Valkey inalcançável: a fila real também falha em vez de pendurar", async () => {
    const queue = createKnowledgeQueue("redis://127.0.0.1:1", "knowledge-unreachable");
    queue.on("error", () => {});
    try {
      await expect(enqueueKnowledge(queue, job, 500)).rejects.toBeInstanceOf(EnqueueTimeoutError);
    } finally {
      await queue.close().catch(() => {});
    }
  });
});
