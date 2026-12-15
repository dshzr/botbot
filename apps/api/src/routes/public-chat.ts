import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { InboxUnavailableError, type IngestDeps, ingestInbound } from "@botbot/channels";
import { isAllowedPublicOrigin, isVisitorToken, visitorExternalId } from "@botbot/core";
import { type Db, getByPublicKey, getBySlug, type PublicInbox, scoped } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { toVisitorMessage } from "../realtime/hub.ts";
import type { VisitorLimits } from "../services/visitor-limits.ts";
import { UUID } from "./common.ts";
import { sendMedia } from "./media.ts";

export type PublicChatOptions = {
  db: Db;
  webUrl: string;
  limits: () => VisitorLimits;
  /** Dependências da entrada de mensagens, abertas no primeiro uso (Valkey e filas). */
  ingestDeps: () => IngestDeps;
  /** Pasta com `widget.js` e `page.js` (build do `@botbot/widget`). */
  scriptsDir: string;
  /** Arquivos de mídia (anexos das mensagens enviadas ao visitante). */
  files: FileStore;
};

const TOO_MANY = { error: "muitas_mensagens", message: "Muitas mensagens, espere um pouco" };
const MAX_TEXT = 4000;
const MAX_HISTORY = 100;
const ALLOW_HEADERS = "Content-Type, X-Visitor-Token";
const ALLOW_METHODS = "GET, POST, OPTIONS";

/** Rotas do visitante: sem sessão do painel, sem o CORS global, com a checagem de Origin própria. */
const chatConfig = { public: true, publicCors: true, cors: false } as const;

const MessageBody = z.object({
  text: z.string().optional(),
  /** Campo isca: gente não vê, robô preenche. */
  website: z.unknown().optional(),
  clientId: z.uuid().optional(),
});

type KeyParams = { publicKey: string };

/** Token do visitante: 32 bytes aleatórios em base64url (gerado só aqui, ruling R-R). */
const newVisitorToken = () => randomBytes(32).toString("base64url");

function headerToken(request: FastifyRequest): string | null {
  const raw = request.headers["x-visitor-token"];
  return isVisitorToken(raw) ? raw : null;
}

/**
 * Rotas públicas do widget e da página `/c/<slug>` (rulings R-R a R-W):
 *
 * - `POST /api/public/chat/:publicKey/session` → `{ visitorToken, conversationId, inbox }`
 * - `POST /api/public/chat/:publicKey/messages` `{ text, website, clientId? }` → 201
 *   `{ messageId, conversationId }`
 * - `GET /api/public/chat/:publicKey/messages?after=<ISO>` → `{ messages }`
 * - `GET /api/public/chat/:publicKey/media/:id` → o arquivo (R-AD): só anexo de mensagem enviada
 *   numa conversa do próprio visitante; qualquer outro caso → 404
 * - `GET /api/public/page/:slug` → `{ publicKey, title, description, color }`
 * - `GET /widget.js` e `GET /page.js` (também em `/api/public/`)
 *
 * O token do visitante vai e volta no cabeçalho `X-Visitor-Token` (nunca na URL, nunca cookie).
 * Os textos do visitante são dados não confiáveis: gravados como vieram (sem espaço nas pontas),
 * mostrados só como texto.
 */
export const publicChatRoutes: FastifyPluginAsync<PublicChatOptions> = async (app, opts) => {
  const { db, webUrl } = opts;

  /**
   * Caixa ativa de widget/página e `Origin` pela regra da caixa (R-N). Respondeu o erro → `null`.
   * Aceita → ecoa a origem (só ela; sem credenciais) para o navegador ler a resposta.
   */
  async function inboxFor(
    request: FastifyRequest<{ Params: KeyParams }>,
    reply: FastifyReply,
  ): Promise<PublicInbox | null> {
    reply.header("vary", "Origin");
    const key = request.params.publicKey;
    const inbox = key.length <= 128 ? await getByPublicKey(db, key) : null;
    if (!inbox || (inbox.channel !== "widget" && inbox.channel !== "pagina_publica")) {
      reply.code(404).send({ error: "caixa_nao_encontrada" });
      return null;
    }
    const origin = request.headers.origin;
    const allowed = isAllowedPublicOrigin({
      origin,
      channel: inbox.channel,
      allowedDomains: inbox.config.allowedDomains,
      webUrl,
    });
    if (!allowed || !origin) {
      reply.code(403).send({ error: "dominio_nao_permitido" });
      return null;
    }
    reply.header("access-control-allow-origin", origin);
    reply.header("access-control-expose-headers", "X-Visitor-Token");
    return inbox;
  }

  app.options<{ Params: KeyParams }>(
    "/api/public/chat/:publicKey/*",
    { config: chatConfig },
    async (request, reply) => {
      if (!(await inboxFor(request, reply))) return reply;
      reply.header("access-control-allow-methods", ALLOW_METHODS);
      reply.header("access-control-allow-headers", ALLOW_HEADERS);
      reply.header("access-control-max-age", "600");
      return reply.code(204).send();
    },
  );

  app.post<{ Params: KeyParams }>(
    "/api/public/chat/:publicKey/session",
    { config: chatConfig, bodyLimit: 1024 },
    async (request, reply) => {
      const inbox = await inboxFor(request, reply);
      if (!inbox) return reply;
      let token = headerToken(request);
      if (!token) {
        if (!(await opts.limits().allowSession(request.ip))) {
          return reply.code(429).send(TOO_MANY);
        }
        token = newVisitorToken();
      }
      const s = scoped(db, inbox.workspaceId);
      const full = await s.inboxes.get(inbox.id);
      if (!full) return reply.code(404).send({ error: "caixa_nao_encontrada" });
      const contact = await s.contacts.upsertByExternalId(inbox.id, visitorExternalId(token), {
        name: null,
      });
      const open = await s.conversations.openFor(contact.id);
      const config = inbox.config;
      reply.header("x-visitor-token", token);
      return {
        visitorToken: token,
        conversationId: open?.id ?? null,
        inbox: {
          title: config.title ?? full.name,
          color: config.color ?? null,
          position: config.position === "left" ? "left" : "right",
          greeting: config.initialMessage ?? null,
        },
      };
    },
  );

  app.post<{ Params: KeyParams }>(
    "/api/public/chat/:publicKey/messages",
    { config: chatConfig, bodyLimit: 32 * 1024 },
    async (request, reply) => {
      const inbox = await inboxFor(request, reply);
      if (!inbox) return reply;
      const token = headerToken(request);
      if (!token) return reply.code(401).send({ error: "visitante_invalido" });
      const parsed = MessageBody.safeParse(request.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: "dados_invalidos" });
      const body = parsed.data;
      // Robô: finge que deu certo, sem gravar nem contar.
      if (body.website !== undefined && body.website !== null && body.website !== "") {
        return reply.code(204).send();
      }
      const text = (body.text ?? "").trim();
      if (text.length < 1 || text.length > MAX_TEXT) {
        return reply.code(400).send({ error: "texto_invalido" });
      }
      const visitorId = visitorExternalId(token);
      if (!(await opts.limits().allowMessage(visitorId, request.ip))) {
        return reply.code(429).send(TOO_MANY);
      }
      try {
        const result = await ingestInbound(opts.ingestDeps(), {
          workspaceId: inbox.workspaceId,
          inboxId: inbox.id,
          externalId: `web:${body.clientId ?? randomUUID()}`,
          contact: { externalId: visitorId, name: null },
          kind: "text",
          text,
          receivedAt: new Date(),
        });
        reply.header("x-visitor-token", token);
        return reply
          .code(201)
          .send({ messageId: result.messageId, conversationId: result.conversationId });
      } catch (err) {
        if (err instanceof InboxUnavailableError) {
          return reply.code(404).send({ error: "caixa_nao_encontrada" });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: KeyParams; Querystring: { after?: string } }>(
    "/api/public/chat/:publicKey/messages",
    { config: chatConfig },
    async (request, reply) => {
      const inbox = await inboxFor(request, reply);
      if (!inbox) return reply;
      const token = headerToken(request);
      if (!token) return reply.code(401).send({ error: "visitante_invalido" });
      const rawAfter = request.query.after;
      let after: Date | undefined;
      if (rawAfter !== undefined) {
        after = new Date(rawAfter);
        if (!z.iso.datetime({ offset: true }).safeParse(rawAfter).success) {
          return reply.code(400).send({ error: "after_invalido" });
        }
      }
      const s = scoped(db, inbox.workspaceId);
      const contact = await s.contacts.findByExternalId(inbox.id, visitorExternalId(token));
      if (!contact) return { messages: [] };
      const rows = await s.messages.listVisibleToContact(contact.id, {
        limit: MAX_HISTORY,
        ...(after ? { after } : {}),
      });
      return {
        messages: rows.map((m) => toVisitorMessage({ ...m, createdAt: m.createdAt.toISOString() })),
      };
    },
  );

  app.get<{ Params: KeyParams & { id: string } }>(
    "/api/public/chat/:publicKey/media/:id",
    { config: chatConfig },
    async (request, reply) => {
      const inbox = await inboxFor(request, reply);
      if (!inbox) return reply;
      const token = headerToken(request);
      if (!token) return reply.code(401).send({ error: "visitante_invalido" });
      const id = request.params.id;
      if (!UUID.test(id)) return reply.code(404).send({ error: "not_found" });
      const s = scoped(db, inbox.workspaceId);
      const contact = await s.contacts.findByExternalId(inbox.id, visitorExternalId(token));
      if (!contact || !(await s.messages.mediaVisibleToContact(contact.id, id))) {
        return reply.code(404).send({ error: "not_found" });
      }
      const media = await s.media.get(id);
      if (!media) return reply.code(404).send({ error: "not_found" });
      return sendMedia(reply, opts.files, media);
    },
  );

  app.get<{ Params: { slug: string } }>(
    "/api/public/page/:slug",
    { config: { public: true } },
    async (request, reply) => {
      const slug = request.params.slug;
      const inbox = slug.length <= 128 ? await getBySlug(db, slug) : null;
      if (inbox?.channel !== "pagina_publica") {
        return reply.code(404).send({ error: "pagina_nao_encontrada" });
      }
      const config = inbox.config;
      return {
        publicKey: inbox.publicKey,
        title: config.title ?? null,
        description: config.description ?? null,
        color: config.color ?? null,
      };
    },
  );

  // Na raiz (trecho do widget) e em `/api/public/` (passa pela regra `/api/*` do proxy reverso
  // em produção, a mesma origem do painel).
  const scripts = ["widget.js", "page.js"] as const;
  const scriptRoutes = scripts.flatMap((name) => [
    { url: `/${name}`, name },
    { url: `/api/public/${name}`, name },
  ]);
  for (const { url, name } of scriptRoutes) {
    app.get(url, { config: { public: true, cors: false } }, async (_request, reply) => {
      let code: Buffer;
      try {
        code = await readFile(join(opts.scriptsDir, name));
      } catch {
        return reply.code(404).send({ error: "script_nao_encontrado" });
      }
      return reply
        .header("content-type", "text/javascript; charset=utf-8")
        .header("cache-control", "public, max-age=300")
        .header("x-content-type-options", "nosniff")
        .send(code);
    });
  }
};
