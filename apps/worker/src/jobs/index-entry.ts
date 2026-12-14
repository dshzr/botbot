import { ParentGoneError, scoped } from "@botbot/db";
import { entryToChunk } from "@botbot/knowledge";
import { UnrecoverableError } from "bullmq";
import type { WorkerDeps } from "../deps.ts";
import { embedderFor, embeddingInput } from "../embed.ts";
import { classify } from "./errors.ts";

/**
 * Indexa uma pergunta manual: exatamente um pedaço. A entrada não tem coluna de status, então
 * o erro só vai para o log; o que não adianta repetir vira `UnrecoverableError` (sem retentativa)
 * e o transitório deixa o BullMQ tentar de novo.
 */
export async function indexEntry(
  deps: WorkerDeps,
  data: { workspaceId: string; entryId: string },
): Promise<void> {
  const s = scoped(deps.db, data.workspaceId);
  const entry = await s.faqEntries.get(data.entryId);
  if (!entry) return;
  try {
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
  } catch (err) {
    if (err instanceof ParentGoneError) return;
    const { message, retriable } = classify(err, deps.log);
    if (retriable) throw err;
    throw new UnrecoverableError(message);
  }
}
