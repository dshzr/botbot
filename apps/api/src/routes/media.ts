import { type Db, type mediaObjects, newId, scoped } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import multipart from "@fastify/multipart";
import type { FastifyInstance, FastifyReply } from "fastify";
import { IdParams, invalidBody, notFound } from "./common.ts";

type Media = typeof mediaObjects.$inferSelect;

export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

/** Tipos aceitos (R-AC). Imagem e PDF têm a assinatura dos primeiros bytes conferida. */
const ALLOWED = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/webm",
  "audio/wav",
]);

const startsWith = (bytes: Buffer, sig: number[], offset = 0) =>
  bytes.length >= offset + sig.length && sig.every((b, i) => bytes[offset + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** Os bytes batem com o tipo declarado? Áudio não tem checagem (formatos com cabeçalho variável). */
export function magicMatches(mediaType: string, bytes: Buffer): boolean {
  switch (mediaType) {
    case "image/png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"));
    case "image/webp":
      return startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8);
    case "application/pdf":
      return startsWith(bytes, ascii("%PDF-"));
    default:
      return true;
  }
}

/** Nome seguro para o `Content-Disposition`: ASCII sem aspas e a versão UTF-8 codificada. */
export function contentDisposition(filename: string | null): string {
  const name = (filename ?? "arquivo").replace(/[\r\n"\\]/g, "").slice(0, 200) || "arquivo";
  const fallback = name.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Entrega o arquivo com `nosniff` e cache privado; o que não é imagem sai como anexo (o navegador
 * não abre PDF ou áudio enviado por terceiros na origem do painel).
 */
export async function sendMedia(reply: FastifyReply, files: FileStore, media: Media) {
  let bytes: Uint8Array;
  try {
    bytes = await files.get(media.fileKey);
  } catch {
    return notFound(reply);
  }
  reply
    .header("content-type", media.mediaType)
    .header("x-content-type-options", "nosniff")
    .header("cache-control", "private, max-age=300");
  if (!media.mediaType.startsWith("image/")) {
    reply.header("content-disposition", contentDisposition(media.filename));
  }
  return reply.send(Buffer.from(bytes));
}

/**
 * Mídia do painel (R-AC): `POST /api/media` (multipart, campo `file`, até 10 MB) → 201 `{ id,
 * mediaType, sizeBytes, filename }`; `GET /api/media/:id` → o arquivo, só para o workspace dono.
 */
export async function mediaRoutes(app: FastifyInstance, opts: { db: Db; files: FileStore }) {
  const { db, files } = opts;

  app.get("/api/media/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const media = await scoped(db, request.ctx.workspaceId).media.get(params.data.id);
    if (!media) return notFound(reply);
    return sendMedia(reply, files, media);
  });

  // O `@fastify/multipart` só existe neste escopo: as demais rotas continuam só JSON.
  await app.register(async (scope) => {
    await scope.register(multipart, {
      throwFileSizeLimit: false,
      limits: { fileSize: MAX_MEDIA_BYTES, files: 1, fields: 5, parts: 10 },
    });

    scope.post("/api/media", { config: { allowMultipart: true } }, async (request, reply) => {
      const file = await request.file();
      if (file?.fieldname !== "file") {
        return invalidBody(reply, [{ path: "file", message: "obrigatório" }]);
      }
      const mediaType = file.mimetype.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!ALLOWED.has(mediaType)) {
        file.file.resume();
        return reply.code(415).send({ error: "tipo_nao_permitido" });
      }
      // O limite vale durante o stream: acima dele o parser para de ler e marca `truncated`.
      const bytes = await file.toBuffer();
      if (file.file.truncated) {
        return reply.code(413).send({ error: "arquivo_grande_demais" });
      }
      if (bytes.length === 0) return invalidBody(reply, [{ path: "file", message: "vazio" }]);
      if (!magicMatches(mediaType, bytes)) {
        return reply.code(415).send({ error: "conteudo_nao_confere" });
      }
      const workspaceId = request.ctx.workspaceId;
      const fileKey = `${workspaceId}/${newId()}`;
      await files.put(fileKey, bytes, mediaType);
      try {
        const media = await scoped(db, workspaceId).media.insert({
          fileKey,
          mediaType,
          sizeBytes: bytes.length,
          filename: (file.filename || "arquivo").slice(0, 255),
        });
        return reply.code(201).send({
          id: media.id,
          mediaType: media.mediaType,
          sizeBytes: media.sizeBytes,
          filename: media.filename,
        });
      } catch (err) {
        await files.delete(fileKey).catch(() => {});
        throw err;
      }
    });
  });
}
