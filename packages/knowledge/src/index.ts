export { chunkSections, entryToChunk } from "./chunk.ts";
export {
  createEmbedder,
  EMBED_BATCH_SIZE,
  EMBEDDING_DIMS,
  type Embedder,
  EmbeddingError,
  type EmbeddingErrorCode,
  type EmbeddingTarget,
} from "./embedder.ts";
export { extractText } from "./extract.ts";
export { htmlToSections } from "./html.ts";
export {
  DEFAULT_MIN_SCORE,
  DEFAULT_MIN_SIMILARITY,
  DEFAULT_SEARCH_LIMIT,
  type SearchHit,
  searchKnowledge,
} from "./search.ts";
export {
  FAQ_TOOL_NAME,
  FAQ_UNAVAILABLE_WARNING,
  prepareKnowledge,
  type TurnKnowledge,
} from "./turn-knowledge.ts";
export {
  type Chunk,
  ExtractError,
  type ExtractErrorCode,
  estimateTokens,
  type Section,
} from "./types.ts";
export { type WorkspaceEmbedderDeps, workspaceEmbedder } from "./workspace-embedder.ts";
