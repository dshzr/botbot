import type { FastifyReply } from "fastify";
import { z } from "zod";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const IdParams = z.object({ id: z.string().regex(UUID) });

export const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not_found" });

export type Issue = { path: string; message: string };

/** Erros do Zod com o caminho em pontos (`model.maxOutputTokens`), relativo a `prefix`. */
export function issuesOf(err: z.ZodError, prefix: string[] = []): Issue[] {
  return err.issues.map((i) => ({
    path: [...prefix, ...i.path.map(String)].join("."),
    message: i.message,
  }));
}

export const invalidBody = (reply: FastifyReply, issues: Issue[]) =>
  reply.code(400).send({ error: "invalid_body", issues });

export const queueUnavailable = (reply: FastifyReply) =>
  reply.code(503).send({ error: "fila_indisponivel" });
