import { ParentGoneError, scoped } from "@botbot/db";
import { chunkSections, ExtractError, extractText, type Section } from "@botbot/knowledge";
import type { WorkerDeps } from "../deps.ts";
import { embedderFor, embeddingInput } from "../embed.ts";
import { fetchPage } from "../fetch-page.ts";
import { classify, MissingFileError } from "./errors.ts";

type Source = NonNullable<
  Awaited<ReturnType<ReturnType<typeof scoped>["knowledgeSources"]["get"]>>
>;

async function sectionsOf(deps: WorkerDeps, source: Source): Promise<Section[]> {
  if (source.kind === "url") {
    if (!source.url) throw new MissingFileError();
    return (await fetchPage(source.url, deps.fetchImpl)).sections;
  }
  if (!source.fileKey) throw new MissingFileError();
  let bytes: Uint8Array;
  try {
    bytes = await deps.files.get(source.fileKey);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new MissingFileError();
    throw err;
  }
  return extractText({ bytes, mediaType: source.mediaType ?? "", filename: source.title });
}

/**
 * Indexa uma fonte: arquivo ou página → texto → pedaços → embeddings → troca dos pedaços.
 * Fonte apagada (antes ou durante) termina sem erro e sem pedaço órfão. Erro permanente (ou
 * transitório na última tentativa) vira status `erro` com o motivo e o job termina; erro
 * transitório antes da última tentativa é relançado para o BullMQ tentar de novo.
 */
export async function indexSource(
  deps: WorkerDeps,
  data: { workspaceId: string; sourceId: string },
  run: { final: boolean },
): Promise<void> {
  const s = scoped(deps.db, data.workspaceId);
  const source = await s.knowledgeSources.get(data.sourceId);
  if (!source) return;
  await s.knowledgeSources.update(source.id, { status: "processando", error: null });

  try {
    const chunks = chunkSections(await sectionsOf(deps, source));
    if (chunks.length === 0) throw new ExtractError("sem_texto");
    const embedder = await embedderFor(deps, data.workspaceId);
    const vectors = await embedder.embed(chunks.map(embeddingInput));
    await s.knowledgeChunks.replaceForSource(
      source.id,
      chunks.map((c, i) => ({
        text: c.text,
        title: c.title,
        page: c.page,
        tokens: c.tokens,
        embedding: vectors[i] as number[],
        embeddingModel: embedder.model,
      })),
    );
    await s.knowledgeSources.update(source.id, {
      status: "pronto",
      error: null,
      indexedAt: new Date(),
    });
  } catch (err) {
    if (err instanceof ParentGoneError) return;
    const { message, retriable } = classify(err, deps.log);
    if (retriable && !run.final) throw err;
    await s.knowledgeSources.update(source.id, { status: "erro", error: message });
  }
}
