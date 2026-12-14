import { decryptSecret, type MasterKeys } from "@botbot/core";
import { type Db, scoped } from "@botbot/db";
import { createEmbedder, type Embedder, EmbeddingError, type EmbeddingTarget } from "./embedder.ts";

export type WorkspaceEmbedderDeps = {
  db: Db;
  keys: MasterKeys;
  nodeEnv: "development" | "test" | "production";
  ollamaUrl: string;
  /** Só vale com `nodeEnv: "test"`; troca qualquer alvo pelo embedder `fake`. */
  embeddingsFake: boolean;
};

/** Embedder do workspace: provedor configurado, ou Ollama local; `fake` só em NODE_ENV=test. */
export async function workspaceEmbedder(
  deps: WorkspaceEmbedderDeps,
  workspaceId: string,
  /** Alvo ainda não gravado (teste antes de trocar a configuração); omitido = o configurado. */
  candidate?: { providerId: string | null; model: string },
): Promise<Embedder> {
  const s = scoped(deps.db, workspaceId);
  const ws = await s.workspace.get();
  const model = candidate?.model ?? ws?.embeddingModel ?? "bge-m3";
  const providerId = candidate ? candidate.providerId : (ws?.embeddingProviderId ?? null);
  const opts = { nodeEnv: deps.nodeEnv, ollamaUrl: deps.ollamaUrl };
  if (deps.embeddingsFake) {
    return createEmbedder(
      {
        kind: "provider",
        provider: { id: "fake", workspaceId, kind: "fake", baseUrl: null, secret: null },
        model,
      },
      opts,
    );
  }
  const provider = providerId ? await s.providers.get(providerId) : null;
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
      provider: {
        id: provider.id,
        workspaceId,
        kind: provider.kind,
        baseUrl: provider.baseUrl,
        secret,
      },
      model,
    };
  }
  return createEmbedder(target, opts);
}
