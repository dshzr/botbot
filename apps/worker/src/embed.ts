import { decryptSecret } from "@botbot/core";
import { scoped } from "@botbot/db";
import {
  type Chunk,
  createEmbedder,
  type Embedder,
  EmbeddingError,
  type EmbeddingTarget,
} from "@botbot/knowledge";
import type { WorkerDeps } from "./deps.ts";

/** Embedder do workspace: provedor configurado, ou Ollama local; `fake` só em NODE_ENV=test. */
export async function embedderFor(deps: WorkerDeps, workspaceId: string): Promise<Embedder> {
  if (deps.embedderFor) return deps.embedderFor(workspaceId);
  const s = scoped(deps.db, workspaceId);
  const ws = await s.workspace.get();
  const model = ws?.embeddingModel ?? "bge-m3";
  const opts = { nodeEnv: deps.nodeEnv, ollamaUrl: deps.ollamaUrl };
  if (deps.embeddingsFake) {
    return createEmbedder(
      {
        kind: "provider",
        provider: { id: "fake", kind: "fake", baseUrl: null, secret: null },
        model,
      },
      opts,
    );
  }
  const provider = ws?.embeddingProviderId ? await s.providers.get(ws.embeddingProviderId) : null;
  let target: EmbeddingTarget = { kind: "ollama-local", model };
  if (provider) {
    let secret: string | null = null;
    try {
      secret = provider.secretEnc ? decryptSecret(provider.secretEnc, deps.keys) : null;
    } catch {
      // Chave mestra errada: o serviço fica "indisponível", sem expor o motivo.
      throw new EmbeddingError("indisponivel", "falha ao ler a chave do provedor");
    }
    target = {
      kind: "provider",
      provider: { id: provider.id, kind: provider.kind, baseUrl: provider.baseUrl, secret },
      model,
    };
  }
  return createEmbedder(target, opts);
}

/** Texto enviado ao embedder: o título/seção vai na frente (o texto gravado não muda). */
export function embeddingInput(chunk: Pick<Chunk, "title" | "text">): string {
  const title = chunk.title?.trim();
  if (!title || chunk.text.startsWith(title)) return chunk.text;
  return `${title}\n\n${chunk.text}`;
}
