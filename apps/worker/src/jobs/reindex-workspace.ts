import { scoped } from "@botbot/db";
import { enqueueKnowledge } from "@botbot/queue";
import type { WorkerDeps } from "../deps.ts";

/** Enfileira todas as fontes e entradas do workspace (ex.: depois de trocar o modelo de embeddings). */
export async function reindexWorkspace(
  deps: WorkerDeps,
  data: { workspaceId: string },
): Promise<void> {
  const { workspaceId } = data;
  const s = scoped(deps.db, workspaceId);
  for (const faq of await s.faqs.list()) {
    for (const source of await s.knowledgeSources.listFor(faq.id)) {
      await s.knowledgeSources.update(source.id, { status: "na_fila", error: null });
      await enqueueKnowledge(deps.queue, {
        name: "index-source",
        data: { workspaceId, sourceId: source.id },
      });
    }
    for (const entry of await s.faqEntries.listFor(faq.id)) {
      await enqueueKnowledge(deps.queue, {
        name: "index-entry",
        data: { workspaceId, entryId: entry.id },
      });
    }
  }
}
