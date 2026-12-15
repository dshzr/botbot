import { isManagedCli } from "@botbot/agent";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { CliUpdateError, type CliUpdater } from "../services/cli-updates.ts";
import { notFound } from "./common.ts";

const forbidden = (reply: FastifyReply) => reply.code(403).send({ error: "forbidden" });

function sendError(request: FastifyRequest, reply: FastifyReply, err: unknown) {
  if (err instanceof CliUpdateError) {
    request.log.warn({ code: err.code }, "atualização do CLI recusada");
    return reply.code(err.status).send({ error: err.code, message: err.message });
  }
  throw err;
}

/**
 * Versões e atualização dos CLIs das assinaturas (P7-12). Só o dono; `:name` fora da tabela fixa
 * (`claude`, `codex`) → 404. A troca vale para os próximos processos; os que rodam terminam.
 */
export async function cliUpdateRoutes(app: FastifyInstance, opts: { updater: CliUpdater }) {
  const { updater } = opts;

  app.get("/api/subscriptions/cli", async (request, reply) => {
    if (request.ctx.role !== "owner") return forbidden(reply);
    return reply.send(await updater.versions());
  });

  app.post<{ Params: { name: string } }>(
    "/api/subscriptions/cli/:name/update",
    async (request, reply) => {
      if (request.ctx.role !== "owner") return forbidden(reply);
      const { name } = request.params;
      if (!isManagedCli(name)) return notFound(reply);
      try {
        const result = await updater.update(name);
        request.log.info(
          { cli: name, version: result.installed, changed: result.changed },
          "CLI atualizado",
        );
        return reply.send(result);
      } catch (err) {
        return sendError(request, reply, err);
      }
    },
  );

  app.post<{ Params: { name: string } }>(
    "/api/subscriptions/cli/:name/rollback",
    async (request, reply) => {
      if (request.ctx.role !== "owner") return forbidden(reply);
      const { name } = request.params;
      if (!isManagedCli(name)) return notFound(reply);
      try {
        const result = await updater.rollback(name);
        request.log.info({ cli: name, version: result.installed }, "CLI voltou à versão anterior");
        return reply.send(result);
      } catch (err) {
        return sendError(request, reply, err);
      }
    },
  );
}
