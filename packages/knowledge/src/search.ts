import { type DbExecutor, type SearchHit, scoped } from "@botbot/db";
import type { Embedder } from "./embedder.ts";

export type { SearchHit };

export const DEFAULT_SEARCH_LIMIT = 6;
/** Pontuação mínima (RRF, k = 60): um trecho que só aparece em 20º lugar de um lado fica abaixo. */
export const DEFAULT_MIN_SCORE = 0.02;

/**
 * Busca nos FAQs do workspace: embeda a consulta, roda a busca híbrida e corta o que ficou
 * abaixo de `minScore`. `faqIds` vazio ou consulta vazia devolvem `[]` sem chamar o embedder.
 * Falha do embedder (`EmbeddingError`) sobe para quem chamou.
 */
export async function searchKnowledge(
  deps: { db: DbExecutor; workspaceId: string; embedder: Embedder },
  input: { faqIds: string[]; query: string; limit?: number; minScore?: number },
): Promise<SearchHit[]> {
  const query = input.query.trim();
  if (input.faqIds.length === 0 || query === "") return [];
  const [embedding] = await deps.embedder.embed([query]);
  if (!embedding) return [];
  const hits = await scoped(deps.db, deps.workspaceId).knowledge.hybridSearch({
    faqIds: input.faqIds,
    embedding,
    embeddingModel: deps.embedder.model,
    text: query,
    limit: input.limit ?? DEFAULT_SEARCH_LIMIT,
  });
  const min = input.minScore ?? DEFAULT_MIN_SCORE;
  return hits.filter((h) => h.score >= min);
}
