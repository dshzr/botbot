import { type Db, DuplicateShortcutError, type quickReplies, scoped } from "@botbot/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { IdParams, invalidBody, issuesOf, notFound } from "./common.ts";

type QuickReply = typeof quickReplies.$inferSelect;

/** Atalho sem a barra do começo, em minúsculas: letras, números, `_` e `-`, até 40. */
const Shortcut = z
  .string()
  .trim()
  .transform((v) => v.replace(/^\//, "").toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9_-]{1,40}$/, "use letras, números, _ ou -"));
const Fields = z
  .object({
    shortcut: Shortcut,
    title: z.string().trim().min(1).max(100),
    text: z.string().trim().min(1).max(4000),
  })
  .strict();
const PatchBody = Fields.partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, "nada para alterar");

const toQuickReply = (q: QuickReply) => ({
  id: q.id,
  shortcut: q.shortcut,
  title: q.title,
  text: q.text,
  createdAt: q.createdAt,
  updatedAt: q.updatedAt,
});

const shortcutTaken = (reply: FastifyReply) => reply.code(409).send({ error: "atalho_em_uso" });

/**
 * Respostas rápidas (ruling R-AE): `GET /api/quick-replies` → `QuickReply[]` (por atalho),
 * `POST` → 201, `PATCH /:id`, `DELETE /:id` → 204. Atalho repetido no workspace → 409.
 */
export async function quickReplyRoutes(app: FastifyInstance, opts: { db: Db }) {
  const sc = (workspaceId: string) => scoped(opts.db, workspaceId);

  app.get("/api/quick-replies", async (request) =>
    (await sc(request.ctx.workspaceId).quickReplies.list()).map(toQuickReply),
  );

  app.post("/api/quick-replies", async (request, reply) => {
    const body = Fields.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    try {
      const row = await sc(request.ctx.workspaceId).quickReplies.insert(body.data);
      return reply.code(201).send(toQuickReply(row));
    } catch (err) {
      if (err instanceof DuplicateShortcutError) return shortcutTaken(reply);
      throw err;
    }
  });

  app.patch("/api/quick-replies/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const s = sc(request.ctx.workspaceId);
    if (!(await s.quickReplies.get(params.data.id))) return notFound(reply);
    const body = PatchBody.safeParse(request.body ?? {});
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    try {
      const row = await s.quickReplies.update(params.data.id, body.data);
      return row ? toQuickReply(row) : notFound(reply);
    } catch (err) {
      if (err instanceof DuplicateShortcutError) return shortcutTaken(reply);
      throw err;
    }
  });

  app.delete("/api/quick-replies/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const row = await sc(request.ctx.workspaceId).quickReplies.remove(params.data.id);
    return row ? reply.code(204).send() : notFound(reply);
  });
}
