import { type Db, scoped } from "@botbot/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { invalidBody, issuesOf } from "./common.ts";

/** Lista IANA do runtime (a mesma que o `Intl` usa para formatar datas). */
const TIMEZONES = new Set(Intl.supportedValuesOf("timeZone"));
// `UTC` não vem na lista de alguns runtimes, mas é um fuso válido.
TIMEZONES.add("UTC");

const PatchBody = z
  .strictObject({
    name: z.string().trim().min(1).max(200).optional(),
    timezone: z
      .string()
      .refine((tz) => TIMEZONES.has(tz), "fuso horário fora da lista IANA")
      .optional(),
  })
  .refine((b) => b.name !== undefined || b.timezone !== undefined, "nada para alterar");

function toPublic(row: { id: string; name: string; timezone: string }) {
  return { id: row.id, name: row.name, timezone: row.timezone };
}

/** Dados do workspace da sessão: nome e fuso horário (só o dono altera). */
export async function workspaceRoutes(app: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  app.patch("/api/workspace", async (request, reply) => {
    if (request.ctx.role !== "owner") return reply.code(403).send({ error: "forbidden" });
    const parsed = PatchBody.safeParse(request.body ?? {});
    if (!parsed.success) return invalidBody(reply, issuesOf(parsed.error));
    const row = await scoped(db, request.ctx.workspaceId).workspace.update(parsed.data);
    if (!row) return reply.code(404).send({ error: "not_found" });
    return toPublic(row);
  });
}
