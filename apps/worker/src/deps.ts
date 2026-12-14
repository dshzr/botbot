import type { MasterKeys } from "@botbot/core";
import type { Db } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import type { Embedder } from "@botbot/knowledge";
import type { KnowledgeQueue } from "@botbot/queue";
import type { Logger } from "pino";

export type WorkerDeps = {
  db: Db;
  files: FileStore;
  /** `fetch` das páginas do dono: em produção `createGuardedFetch({ allowPrivate: false })`. */
  fetchImpl: typeof fetch;
  keys: MasterKeys;
  queue: KnowledgeQueue;
  log: Logger;
  nodeEnv: "development" | "test" | "production";
  ollamaUrl: string;
  embeddingsFake: boolean;
  /** Troca o resolvedor de embeddings (testes). */
  embedderFor?: (workspaceId: string) => Promise<Embedder>;
};

/** `final`: última tentativa do BullMQ; erros que dariam nova tentativa viram `erro` no banco. */
export type RunInfo = { final: boolean };
