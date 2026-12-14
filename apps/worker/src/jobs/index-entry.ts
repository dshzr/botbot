import { ParentGoneError, scoped } from "@botbot/db";
import { entryToChunk } from "@botbot/knowledge";
import { UnrecoverableError } from "bullmq";
import type { WorkerDeps } from "../deps.ts";
import { embedderFor, embeddingInput } from "../embed.ts";
import { classify } from "./errors.ts";

/** Rodadas máximas quando a entrada ou o modelo mudam no meio do job. */
const MAX_ROUNDS = 3;

/**
 * Indexa uma pergunta manual: exatamente um pedaço. A entrada não tem coluna de status: se a
 * indexação falha de vez (erro permanente ou última tentativa), grava o pedaço SEM vetor, para
 * a busca textual ainda achar a entrada e o status do workspace contá-la como `erro`.
 * O que não adianta repetir vira `UnrecoverableError` e o transitório deixa o BullMQ tentar de novo.
 * Se a entrada (ou o modelo) mudou enquanto o job rodava, refaz: pedidos iguais feitos durante o
 * job são ignorados pela fila.
 */
export async function indexEntry(
  deps: WorkerDeps,
  data: { workspaceId: string; entryId: string },
  run: { final: boolean } = { final: true },
): Promise<void> {
  const s = scoped(deps.db, data.workspaceId);
  let entry = await s.faqEntries.get(data.entryId);
  if (!entry) return;
  try {
    for (let round = 1; ; round++) {
      const chunk = entryToChunk(entry);
      const embedder = await embedderFor(deps, data.workspaceId);
      const [vector] = await embedder.embed([embeddingInput(chunk)]);
      await s.knowledgeChunks.replaceForEntry(entry.id, {
        text: chunk.text,
        title: chunk.title,
        page: chunk.page,
        tokens: chunk.tokens,
        embedding: vector as number[],
        embeddingModel: embedder.model,
      });
      const fresh = await s.faqEntries.get(entry.id);
      const latest = await embedderFor(deps, data.workspaceId).catch(() => embedder);
      const stale =
        !!fresh &&
        (fresh.updatedAt.getTime() !== entry.updatedAt.getTime() ||
          latest.model !== embedder.model);
      if (!stale || round >= MAX_ROUNDS) return;
      entry = fresh;
    }
  } catch (err) {
    if (err instanceof ParentGoneError) return;
    const { message, retriable } = classify(err, deps.log);
    if (retriable && !run.final) throw err;
    await markFailed(deps, data.workspaceId, entry);
    if (retriable) throw err;
    throw new UnrecoverableError(message);
  }
}

async function markFailed(
  deps: WorkerDeps,
  workspaceId: string,
  entry: Parameters<typeof entryToChunk>[0] & { id: string },
): Promise<void> {
  try {
    const chunk = entryToChunk(entry);
    await scoped(deps.db, workspaceId).knowledgeChunks.replaceForEntry(entry.id, {
      text: chunk.text,
      title: chunk.title,
      page: chunk.page,
      tokens: chunk.tokens,
      embedding: null,
      embeddingModel: null,
    });
  } catch (err) {
    if (err instanceof ParentGoneError) return;
    deps.log.error(
      { errorType: err instanceof Error ? err.name : typeof err },
      "falha ao marcar entrada como erro",
    );
  }
}
