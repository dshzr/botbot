import { type Chunk, type Embedder, workspaceEmbedder } from "@botbot/knowledge";
import type { WorkerDeps } from "./deps.ts";

/** Embedder do workspace (lógica compartilhada com a API); testes podem injetar `deps.embedderFor`. */
export async function embedderFor(deps: WorkerDeps, workspaceId: string): Promise<Embedder> {
  if (deps.embedderFor) return deps.embedderFor(workspaceId);
  return workspaceEmbedder(deps, workspaceId);
}

/** Texto enviado ao embedder: o título/seção vai na frente (o texto gravado não muda). */
export function embeddingInput(chunk: Pick<Chunk, "title" | "text">): string {
  const title = chunk.title?.trim();
  if (!title || chunk.text.startsWith(title)) return chunk.text;
  return `${title}\n\n${chunk.text}`;
}
