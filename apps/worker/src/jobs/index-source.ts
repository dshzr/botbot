import { ParentGoneError, scoped } from "@botbot/db";
import { chunkSections, ExtractError, extractText, type Section } from "@botbot/knowledge";
import type { WorkerDeps } from "../deps.ts";
import { embedderFor, embeddingInput } from "../embed.ts";
import { fetchPage } from "../fetch-page.ts";
import { URL_NO_TEXT_MESSAGE } from "../messages.ts";
import { classify, MissingFileError } from "./errors.ts";

type Source = NonNullable<
  Awaited<ReturnType<ReturnType<typeof scoped>["knowledgeSources"]["get"]>>
>;

/** Rodadas extras quando o modelo de embeddings muda no meio do job (ver `indexSource`). */
const MAX_ROUNDS = 3;

async function sectionsOf(
  deps: WorkerDeps,
  source: Source,
): Promise<{ sections: Section[]; pageTitle: string | null }> {
  if (source.kind === "url") {
    if (!source.url) throw new MissingFileError();
    const page = await fetchPage(source.url, deps.fetchImpl);
    return { sections: page.sections, pageTitle: page.title };
  }
  if (!source.fileKey) throw new MissingFileError();
  let bytes: Uint8Array;
  try {
    bytes = await deps.files.get(source.fileKey);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new MissingFileError();
    throw err;
  }
  const sections = await extractText({
    bytes,
    mediaType: source.mediaType ?? "",
    filename: source.title,
  });
  return { sections, pageTitle: null };
}

/** O título de uma fonte URL começa como o host; depois da busca vira o `<title>` da página. */
function hostnameOf(url: string | null): string | null {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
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
    const { sections, pageTitle } = await sectionsOf(deps, source);
    const chunks = chunkSections(sections);
    if (chunks.length === 0) throw new ExtractError("sem_texto");
    // Um pedido de reindexação (troca de modelo) enquanto este job roda é ignorado pela fila:
    // por isso, depois de gravar, confere se o modelo mudou e refaz com o novo.
    for (let round = 1; ; round++) {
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
      const latest = await embedderFor(deps, data.workspaceId).catch(() => embedder);
      if (latest.model === embedder.model || round >= MAX_ROUNDS) break;
    }
    const newTitle =
      source.kind === "url" && pageTitle && source.title === hostnameOf(source.url)
        ? { title: pageTitle.slice(0, 200) }
        : {};
    await s.knowledgeSources.update(source.id, {
      ...newTitle,
      status: "pronto",
      error: null,
      indexedAt: new Date(),
    });
  } catch (err) {
    if (err instanceof ParentGoneError) return;
    const classified = classify(err, deps.log);
    const { retriable } = classified;
    if (retriable && !run.final) throw err;
    const message =
      source.kind === "url" && err instanceof ExtractError && err.code === "sem_texto"
        ? URL_NO_TEXT_MESSAGE
        : classified.message;
    await s.knowledgeSources.update(source.id, { status: "erro", error: message });
  }
}
