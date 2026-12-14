import { scoped } from "@botbot/db";
import {
  connectionFromUrl,
  KNOWLEDGE_QUEUE,
  type KnowledgeJob,
  KnowledgeJobSchema,
} from "@botbot/queue";
import { type Job, UnrecoverableError, Worker } from "bullmq";
import type { WorkerDeps } from "./deps.ts";
import { indexEntry } from "./jobs/index-entry.ts";
import { indexSource } from "./jobs/index-source.ts";
import { reindexWorkspace } from "./jobs/reindex-workspace.ts";
import { UNKNOWN_MESSAGE } from "./messages.ts";

export const CONCURRENCY = 2;

/** Roda um job da fila `knowledge`. */
export async function processKnowledgeJob(
  deps: WorkerDeps,
  job: Pick<Job, "name" | "data" | "attemptsMade" | "opts">,
): Promise<void> {
  const parsed = KnowledgeJobSchema.safeParse({ name: job.name, data: job.data });
  if (!parsed.success) throw new UnrecoverableError("payload inválido");
  const run = { final: job.attemptsMade + 1 >= (job.opts.attempts ?? 1) };
  const msg: KnowledgeJob = parsed.data;
  switch (msg.name) {
    case "index-source":
      return indexSource(deps, msg.data, run);
    case "index-entry":
      return indexEntry(deps, msg.data, run);
    case "reindex-workspace":
      return reindexWorkspace(deps, msg.data);
  }
}

export function startWorker(
  deps: WorkerDeps,
  valkeyUrl: string,
  queueName = KNOWLEDGE_QUEUE,
): Worker {
  const worker = new Worker(queueName, (job) => processKnowledgeJob(deps, job), {
    connection: connectionFromUrl(valkeyUrl),
    concurrency: CONCURRENCY,
  });
  worker.on("failed", (job, err) => {
    deps.log.warn(
      { job: job?.name, attempt: job?.attemptsMade, errorType: err.name },
      "job falhou",
    );
    if (job) void markSourceFailed(deps, job);
  });
  worker.on("error", (err) => deps.log.error({ errorType: err.name }, "erro no worker"));
  return worker;
}

/**
 * Última tentativa esgotada (erro fora do `catch` do job, ex.: falha do banco ou job travado):
 * a fonte que ficou `processando`/`na_fila` vira `erro`, senão a tela espera para sempre.
 */
export async function markSourceFailed(
  deps: WorkerDeps,
  job: Pick<Job, "name" | "data" | "attemptsMade" | "opts">,
): Promise<void> {
  if (job.name !== "index-source" || job.attemptsMade < (job.opts.attempts ?? 1)) return;
  const parsed = KnowledgeJobSchema.safeParse({ name: job.name, data: job.data });
  if (!parsed.success || parsed.data.name !== "index-source") return;
  try {
    const s = scoped(deps.db, parsed.data.data.workspaceId);
    const source = await s.knowledgeSources.get(parsed.data.data.sourceId);
    if (source && (source.status === "processando" || source.status === "na_fila")) {
      await s.knowledgeSources.update(source.id, { status: "erro", error: UNKNOWN_MESSAGE });
    }
  } catch (err) {
    deps.log.error(
      { errorType: err instanceof Error ? err.name : typeof err },
      "falha ao marcar fonte como erro",
    );
  }
}
