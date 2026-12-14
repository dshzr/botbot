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
      return indexEntry(deps, msg.data);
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
  });
  worker.on("error", (err) => deps.log.error({ errorType: err.name }, "erro no worker"));
  return worker;
}
