import { type Db, scoped } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import multipart from "@fastify/multipart";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  cleanFilename,
  type Enqueue,
  knowledgeService,
  MAX_UPLOAD_BYTES,
  QueueUnavailableError,
  type SourceRow,
  UploadError,
  type UrlLookup,
  UrlNotAllowedError,
} from "../services/knowledge.ts";
import { IdParams, invalidBody, issuesOf, notFound, queueUnavailable, UUID } from "./common.ts";

const SourceParams = z.object({ id: z.string().regex(UUID), sourceId: z.string().regex(UUID) });
const UrlBody = z.object({ url: z.string().trim().min(1).max(2000) });
/** Texto colado: até 1 MB em UTF-8 (o resto passa pelo mesmo caminho do upload `.md`). */
const MAX_TEXT_BYTES = 1024 * 1024;
const TextBody = z
  .object({
    title: z.string().trim().min(1).max(200),
    text: z.string().trim().min(1).max(MAX_TEXT_BYTES),
  })
  .strict();

export const toSource = (s: SourceRow) => ({
  id: s.id,
  kind: s.kind,
  title: s.title,
  url: s.url,
  mediaType: s.mediaType,
  sizeBytes: s.sizeBytes,
  status: s.status,
  error: s.error,
  chunkCount: s.chunkCount,
  indexedAt: s.indexedAt,
});

export async function knowledgeSourceRoutes(
  app: FastifyInstance,
  opts: { db: Db; files: FileStore; enqueue: Enqueue; lookup?: UrlLookup },
) {
  const { db } = opts;
  const svc = (workspaceId: string) => knowledgeService(db, workspaceId, opts);
  const hasFaq = async (workspaceId: string, faqId: string) =>
    (await scoped(db, workspaceId).faqs.get(faqId)) !== null;

  app.get("/api/faqs/:id/sources", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { workspaceId } = request.ctx;
    if (!(await hasFaq(workspaceId, params.data.id))) return notFound(reply);
    return (await scoped(db, workspaceId).knowledgeSources.listFor(params.data.id)).map(toSource);
  });

  app.post("/api/faqs/:id/sources/url", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { workspaceId } = request.ctx;
    if (!(await hasFaq(workspaceId, params.data.id))) return notFound(reply);
    const body = UrlBody.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    try {
      const source = await svc(workspaceId).addUrl(params.data.id, body.data.url);
      return reply.code(201).send(toSource(source));
    } catch (err) {
      if (err instanceof UrlNotAllowedError) {
        return reply.code(400).send({ error: "url_nao_permitida" });
      }
      if (err instanceof QueueUnavailableError) return queueUnavailable(reply);
      throw err;
    }
  });

  /**
   * Fonte de texto colado (Copiloto: texto extraído de um anexo ou ditado pelo dono). Vira um
   * arquivo `.md` e segue o mesmo caminho do upload: 201 `Source`, 400 corpo inválido, 413 grande.
   */
  app.post("/api/faqs/:id/sources/text", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { workspaceId } = request.ctx;
    if (!(await hasFaq(workspaceId, params.data.id))) return notFound(reply);
    const body = TextBody.safeParse(request.body ?? {});
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const bytes = new TextEncoder().encode(body.data.text);
    if (bytes.byteLength > MAX_TEXT_BYTES) {
      return reply.code(413).send({ error: "arquivo_grande_demais" });
    }
    const base = cleanFilename(body.data.title).replace(/\.(md|markdown|txt)$/i, "");
    try {
      const source = await svc(workspaceId).uploadFile(params.data.id, {
        filename: `${base}.md`,
        type: "text/markdown",
        bytes,
      });
      return reply.code(201).send(toSource(source));
    } catch (err) {
      if (err instanceof UploadError) {
        const status = err.code === "arquivo_grande_demais" ? 413 : 415;
        return reply.code(status).send({ error: err.code });
      }
      if (err instanceof QueueUnavailableError) return queueUnavailable(reply);
      throw err;
    }
  });

  /** Dono do FAQ da URL e da fonte (a fonte precisa pertencer a esse FAQ). */
  async function ownedSource(workspaceId: string, faqId: string, sourceId: string) {
    const source = await scoped(db, workspaceId).knowledgeSources.get(sourceId);
    return source && source.faqId === faqId ? source : null;
  }

  app.post("/api/faqs/:id/sources/:sourceId/refresh", async (request, reply) => {
    const params = SourceParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { workspaceId } = request.ctx;
    const source = await ownedSource(workspaceId, params.data.id, params.data.sourceId);
    if (!source) return notFound(reply);
    try {
      const updated = await svc(workspaceId).refreshSource(source);
      return updated ? toSource(updated) : notFound(reply);
    } catch (err) {
      if (err instanceof QueueUnavailableError) return queueUnavailable(reply);
      throw err;
    }
  });

  app.delete("/api/faqs/:id/sources/:sourceId", async (request, reply) => {
    const params = SourceParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const { workspaceId } = request.ctx;
    if (!(await ownedSource(workspaceId, params.data.id, params.data.sourceId))) {
      return notFound(reply);
    }
    await svc(workspaceId).removeSource(params.data.sourceId);
    return reply.code(204).send();
  });

  // O `@fastify/multipart` só existe neste escopo: as demais rotas continuam só JSON.
  await app.register(async (scope) => {
    await scope.register(multipart, {
      throwFileSizeLimit: false,
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5, parts: 10 },
    });

    scope.post(
      "/api/faqs/:id/sources/upload",
      { config: { allowMultipart: true } },
      async (request, reply) => {
        const params = IdParams.safeParse(request.params);
        if (!params.success) return notFound(reply);
        const { workspaceId } = request.ctx;
        if (!(await hasFaq(workspaceId, params.data.id))) return notFound(reply);

        const file = await request.file();
        if (file?.fieldname !== "file") {
          return invalidBody(reply, [{ path: "file", message: "obrigatório" }]);
        }
        // O limite vale durante o stream: acima dele o parser para de ler e marca `truncated`.
        const bytes = await file.toBuffer();
        if (file.file.truncated) {
          return reply.code(413).send({ error: "arquivo_grande_demais" });
        }
        try {
          const source = await svc(workspaceId).uploadFile(params.data.id, {
            filename: file.filename,
            type: file.mimetype,
            bytes,
          });
          return reply.code(201).send(toSource(source));
        } catch (err) {
          if (err instanceof UploadError) {
            const status = err.code === "arquivo_grande_demais" ? 413 : 415;
            return reply.code(status).send({ error: err.code });
          }
          if (err instanceof QueueUnavailableError) return queueUnavailable(reply);
          throw err;
        }
      },
    );
  });
}
