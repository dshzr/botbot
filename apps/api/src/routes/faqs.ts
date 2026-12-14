import { type Db, scoped } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Enqueue, knowledgeService, QueueUnavailableError } from "../services/knowledge.ts";
import { IdParams, invalidBody, issuesOf, notFound, queueUnavailable, UUID } from "./common.ts";

const Name = z.string().trim().min(1).max(100);
const Text = z.string().trim().min(1).max(10_000);
const EntryFields = z.object({
  question: z.string().trim().min(1).max(1000),
  variations: z.array(z.string().trim().min(1).max(1000)).max(50),
  answer: Text,
});
const EntryBody = EntryFields.extend({ variations: EntryFields.shape.variations.default([]) });
// Sem `default` no PATCH: campo ausente não pode apagar as variações.
const EntryPatch = EntryFields.partial().refine(
  (b) => Object.keys(b).length > 0,
  "nada para alterar",
);
const EntryParams = z.object({ id: z.string().regex(UUID), entryId: z.string().regex(UUID) });
const ListQuery = z.object({ q: z.string().max(200).optional() });

export async function faqRoutes(
  app: FastifyInstance,
  opts: { db: Db; files: FileStore; enqueue: Enqueue },
) {
  const { db } = opts;
  const sc = (workspaceId: string) => scoped(db, workspaceId);
  const svc = (workspaceId: string) => knowledgeService(db, workspaceId, opts);

  const toFaq = (
    faq: { id: string; name: string; updatedAt: Date },
    counts: { entryCount: number; sourceCount: number; errorCount: number },
  ) => ({ id: faq.id, name: faq.name, ...counts, updatedAt: faq.updatedAt });

  const toEntry = (e: {
    id: string;
    question: string;
    variations: string[];
    answer: string;
    updatedAt: Date;
  }) => ({
    id: e.id,
    question: e.question,
    variations: e.variations,
    answer: e.answer,
    updatedAt: e.updatedAt,
  });

  app.get("/api/faqs", async (request) => {
    const query = ListQuery.safeParse(request.query);
    const rows = await svc(request.ctx.workspaceId).listFaqs(
      query.success ? query.data.q : undefined,
    );
    return rows.map(({ faq, ...counts }) => toFaq(faq, counts));
  });

  app.post("/api/faqs", async (request, reply) => {
    const body = z.object({ name: Name }).safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const faq = await sc(request.ctx.workspaceId).faqs.insert({ name: body.data.name });
    return reply.code(201).send(toFaq(faq, { entryCount: 0, sourceCount: 0, errorCount: 0 }));
  });

  app.get("/api/faqs/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const faq = await sc(request.ctx.workspaceId).faqs.get(params.data.id);
    if (!faq) return notFound(reply);
    return toFaq(faq, await svc(request.ctx.workspaceId).faqCounts(faq.id));
  });

  app.patch("/api/faqs/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const s = sc(request.ctx.workspaceId);
    if (!(await s.faqs.get(params.data.id))) return notFound(reply);
    const body = z.object({ name: Name }).safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const faq = await s.faqs.update(params.data.id, { name: body.data.name });
    if (!faq) return notFound(reply);
    return toFaq(faq, await svc(request.ctx.workspaceId).faqCounts(faq.id));
  });

  app.delete("/api/faqs/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const row = await svc(request.ctx.workspaceId).removeFaq(params.data.id);
    return row ? reply.code(204).send() : notFound(reply);
  });

  app.get("/api/faqs/:id/entries", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const s = sc(request.ctx.workspaceId);
    if (!(await s.faqs.get(params.data.id))) return notFound(reply);
    return (await s.faqEntries.listFor(params.data.id)).map(toEntry);
  });

  app.post("/api/faqs/:id/entries", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    if (!(await sc(request.ctx.workspaceId).faqs.get(params.data.id))) return notFound(reply);
    const body = EntryBody.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    try {
      const entry = await svc(request.ctx.workspaceId).createEntry(params.data.id, body.data);
      return reply.code(201).send(toEntry(entry));
    } catch (err) {
      if (err instanceof QueueUnavailableError) return queueUnavailable(reply);
      throw err;
    }
  });

  /** A entrada precisa ser do FAQ da URL (e este, do workspace). */
  async function ownedEntry(workspaceId: string, faqId: string, entryId: string) {
    const entry = await sc(workspaceId).faqEntries.get(entryId);
    return entry && entry.faqId === faqId ? entry : null;
  }

  app.patch("/api/faqs/:id/entries/:entryId", async (request, reply) => {
    const params = EntryParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { workspaceId } = request.ctx;
    if (!(await ownedEntry(workspaceId, params.data.id, params.data.entryId)))
      return notFound(reply);
    const body = EntryPatch.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    try {
      const entry = await svc(workspaceId).updateEntry(params.data.entryId, body.data);
      return entry ? toEntry(entry) : notFound(reply);
    } catch (err) {
      if (err instanceof QueueUnavailableError) return queueUnavailable(reply);
      throw err;
    }
  });

  app.delete("/api/faqs/:id/entries/:entryId", async (request, reply) => {
    const params = EntryParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { workspaceId } = request.ctx;
    if (!(await ownedEntry(workspaceId, params.data.id, params.data.entryId)))
      return notFound(reply);
    await sc(workspaceId).faqEntries.remove(params.data.entryId);
    return reply.code(204).send();
  });
}
