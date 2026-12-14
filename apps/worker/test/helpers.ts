import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMasterKeys } from "@botbot/core";
import { type Db, scoped } from "@botbot/db";
import { createDiskStore, type FileStore } from "@botbot/files";
import { createKnowledgeQueue, type KnowledgeQueue } from "@botbot/queue";
import { pino } from "pino";
import { afterAll, beforeAll } from "vitest";
import type { WorkerDeps } from "../src/deps.ts";

export function valkeyUrl(): string {
  if (!process.env.VALKEY_URL) {
    try {
      process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
    } catch {
      // sem .env: segue com o ambiente
    }
  }
  const url = process.env.VALKEY_URL;
  if (!url) throw new Error("VALKEY_URL não definida (rode `pnpm db:up` e confira o .env)");
  return url;
}

export const fixture = async (name: string) =>
  new Uint8Array(
    await (await import("node:fs/promises")).readFile(
      fileURLToPath(new URL(`../../../packages/knowledge/test/fixtures/${name}`, import.meta.url)),
    ),
  );

/** Pasta de arquivos temporária + fila de teste (nome único, limpa no fim) + deps do worker. */
export function useWorkerEnv(db: () => Db) {
  let dir: string;
  let files: FileStore;
  let queue: KnowledgeQueue;
  const queueName = `knowledge-test-${randomBytes(4).toString("hex")}`;
  const logs: string[] = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "botbot-worker-"));
    files = createDiskStore(dir);
    queue = createKnowledgeQueue(valkeyUrl(), queueName);
  });
  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    await rm(dir, { recursive: true, force: true });
  });

  const deps = (over: Partial<WorkerDeps> = {}): WorkerDeps => ({
    db: db(),
    files,
    fetchImpl: fetch,
    keys: loadMasterKeys({ BOTBOT_MASTER_KEY: randomBytes(32).toString("base64") }),
    queue,
    log: pino(
      { level: "debug" },
      {
        write: (line: string) => {
          logs.push(line);
        },
      },
    ),
    nodeEnv: "test",
    ollamaUrl: "http://127.0.0.1:1/v1",
    embeddingsFake: true,
    ...over,
  });

  return { deps, logs, queueName, files: () => files, queue: () => queue };
}

export async function makeFaq(db: Db, workspaceId: string) {
  return scoped(db, workspaceId).faqs.insert({ name: "FAQ" });
}
