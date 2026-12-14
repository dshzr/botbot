import { type DbExecutor, DEFAULT_MIN_SIMILARITY, type SearchHit, scoped } from "@botbot/db";
import type { Embedder } from "./embedder.ts";

export type { SearchHit };

export const DEFAULT_SEARCH_LIMIT = 6;
/** Pontuação mínima (RRF, k = 60): ficar entre os 20 primeiros de um dos lados já basta. */
export const DEFAULT_MIN_SCORE = 1 / (60 + 20);
export { DEFAULT_MIN_SIMILARITY };

/**
 * Busca nos FAQs do workspace: embeda a consulta, roda a busca híbrida e corta o que ficou
 * abaixo de `minScore`. `faqIds` vazio ou consulta vazia devolvem `[]` sem chamar o embedder.
 * Falha do embedder (`EmbeddingError`) sobe para quem chamou.
 */
export async function searchKnowledge(
  deps: { db: DbExecutor; workspaceId: string; embedder: Embedder; signal?: AbortSignal },
  input: {
    faqIds: string[];
    query: string;
    limit?: number;
    minScore?: number;
    minSimilarity?: number;
  },
): Promise<SearchHit[]> {
  const query = input.query.trim();
  if (input.faqIds.length === 0 || query === "") return [];
  const [embedding] = await deps.embedder.embed(
    [query],
    deps.signal ? { signal: deps.signal } : undefined,
  );
  if (!embedding) return [];
  const hits = await scoped(deps.db, deps.workspaceId).knowledge.hybridSearch({
    faqIds: input.faqIds,
    embedding,
    embeddingModel: deps.embedder.model,
    text: query,
    limit: input.limit ?? DEFAULT_SEARCH_LIMIT,
    minSimilarity: input.minSimilarity ?? DEFAULT_MIN_SIMILARITY,
  });
  const min = input.minScore ?? DEFAULT_MIN_SCORE;
  return hits.filter((h) => h.score >= min);
}
