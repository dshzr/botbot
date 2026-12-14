import { scoped } from "@botbot/db";
import { enqueueKnowledge } from "@botbot/queue";
import type { WorkerDeps } from "../deps.ts";

/**
 * Enfileira as fontes e entradas do workspace (ex.: depois de trocar o modelo de embeddings).
 * Com `onlyPending` só o que falta: fontes fora de `pronto` ou com pedaços de outro modelo e
 * entradas sem vetor do modelo atual ("Tentar de novo" na tela de embeddings).
 */
export async function reindexWorkspace(
  deps: WorkerDeps,
  data: { workspaceId: string; onlyPending?: boolean },
): Promise<void> {
  const { workspaceId } = data;
  const s = scoped(deps.db, workspaceId);
  let only: { sourceIds: Set<string>; entryIds: Set<string> } | null = null;
  if (data.onlyPending) {
    const ws = await s.workspace.get();
    if (!ws) return;
    const pending = await s.knowledge.pendingItems(ws.embeddingModel);
    only = { sourceIds: new Set(pending.sourceIds), entryIds: new Set(pending.entryIds) };
  }
  for (const faq of await s.faqs.list()) {
    for (const source of await s.knowledgeSources.listFor(faq.id)) {
      if (only && !only.sourceIds.has(source.id)) continue;
      await s.knowledgeSources.update(source.id, { status: "na_fila", error: null });
      await enqueueKnowledge(deps.queue, {
        name: "index-source",
        data: { workspaceId, sourceId: source.id },
      });
    }
    for (const entry of await s.faqEntries.listFor(faq.id)) {
      if (only && !only.entryIds.has(entry.id)) continue;
      await enqueueKnowledge(deps.queue, {
        name: "index-entry",
        data: { workspaceId, entryId: entry.id },
      });
    }
  }
}
