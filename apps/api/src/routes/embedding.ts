import { type Db, scoped } from "@botbot/db";
import { type Embedder, EmbeddingError } from "@botbot/knowledge";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Enqueue } from "../services/knowledge.ts";
import { invalidBody, issuesOf, UUID } from "./common.ts";

const PutBody = z.object({
  providerId: z.string().regex(UUID).nullable(),
  model: z.string().trim().min(1).max(200),
});

const TEST_PHRASE = "Qual é o horário de atendimento?";

export async function embeddingRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    enqueue: Enqueue;
    embedderFor: (
      workspaceId: string,
      candidate?: { providerId: string | null; model: string },
    ) => Promise<Embedder>;
  },
) {
  const { db } = opts;

  app.get("/api/workspace/embedding", async (request, reply) => {
    const s = scoped(db, request.ctx.workspaceId);
    const ws = await s.workspace.get();
    if (!ws) return reply.code(404).send({ error: "not_found" });
    const { sources, entries } = await s.knowledge.indexStatus(ws.embeddingModel);
    const sourceTotal = Object.values(sources).reduce((a, n) => a + (n ?? 0), 0);
    const pronto = (sources.pronto ?? 0) + entries.indexed;
    const erro = (sources.erro ?? 0) + entries.failed;
    const total = sourceTotal + entries.total;
    return {
      target: ws.embeddingProviderId ?? "ollama-local",
      model: ws.embeddingModel,
      status: { total, pronto, erro, pendente: total - pronto - erro },
    };
  });

  app.put("/api/workspace/embedding", async (request, reply) => {
    if (request.ctx.role !== "owner") return reply.code(403).send({ error: "forbidden" });
    const body = PutBody.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const { providerId, model } = body.data;
    const { workspaceId } = request.ctx;
    const s = scoped(db, workspaceId);

    // O provedor precisa ser deste workspace, antes de qualquer teste de rede.
    if (providerId && !(await s.providers.get(providerId))) {
      return reply.code(404).send({ error: "provider_not_found" });
    }
    try {
      const embedder = await opts.embedderFor(workspaceId, { providerId, model });
      await embedder.embed([TEST_PHRASE]);
    } catch (err) {
      if (err instanceof EmbeddingError) {
        return reply.code(400).send({ error: err.code, message: err.message });
      }
      throw err;
    }

    const before = await s.workspace.get();
    if (!before) return reply.code(404).send({ error: "not_found" });
    const changed =
      before.embeddingModel !== model || (before.embeddingProviderId ?? null) !== providerId;
    if (changed) {
      await s.workspace.update({ embeddingProviderId: providerId, embeddingModel: model });
      // Já marca as fontes como pendentes: o status não pode dizer "tudo pronto" antes do job rodar.
      const queued = await s.knowledgeSources.markReadyAsQueued();
      try {
        await opts.enqueue({ name: "reindex-workspace", data: { workspaceId } });
      } catch {
        // Sem job a troca deixaria pedaços do modelo antigo: desfaz e avisa.
        await s.knowledgeSources.restoreReady(queued);
        await s.workspace.update({
          embeddingProviderId: before.embeddingProviderId,
          embeddingModel: before.embeddingModel,
        });
        return reply.code(503).send({ error: "fila_indisponivel" });
      }
    }
    return { target: providerId ?? "ollama-local", model, reindexing: changed };
  });

  /** "Tentar de novo": reindexa só o que falta (fontes com erro/antigas, entradas sem vetor). */
  app.post("/api/workspace/embedding/retry", async (request, reply) => {
    if (request.ctx.role !== "owner") return reply.code(403).send({ error: "forbidden" });
    const { workspaceId } = request.ctx;
    try {
      await opts.enqueue({ name: "reindex-workspace", data: { workspaceId, onlyPending: true } });
    } catch {
      return reply.code(503).send({ error: "fila_indisponivel" });
    }
    return reply.code(202).send({ ok: true });
  });
}
