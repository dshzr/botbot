import {
  CONVERSATION_FILTERS,
  type ConversationCursor,
  type Db,
  type messages,
  type Scoped,
  scoped,
} from "@botbot/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  type ActionError,
  type ApiPipelineDeps,
  conversationService,
} from "../services/conversations.ts";
import { IdParams, invalidBody, issuesOf, notFound, UUID } from "./common.ts";

type Message = typeof messages.$inferSelect;

const PAGE_SIZE = 30;
const MESSAGES_PAGE = 50;
const MAX_TEXT = 4000;

/** Texto de `timestamptz::text` do Postgres (microssegundos preservados). */
const PG_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2}){0,2}$/;

export function encodeCursor(c: ConversationCursor): string {
  return Buffer.from(JSON.stringify([c.at, c.id])).toString("base64url");
}

export function decodeCursor(raw: string): ConversationCursor | null {
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(v) || v.length !== 2) return null;
    const [at, id] = v;
    if (typeof at !== "string" || !PG_TIMESTAMP.test(at)) return null;
    if (typeof id !== "string" || !UUID.test(id)) return null;
    return { at, id };
  } catch {
    return null;
  }
}

const ListQuery = z
  .object({
    filter: z.enum(CONVERSATION_FILTERS).default("abertas"),
    q: z.string().max(200).optional(),
    cursor: z.string().max(200).optional(),
    inboxId: z.string().regex(UUID).optional(),
  })
  .strict();
const DetailQuery = z.object({ before: z.string().regex(UUID).optional() }).strict();
const ReplyBody = z
  .object({
    text: z
      .string()
      .max(MAX_TEXT * 2)
      .default(""),
    mediaId: z.string().regex(UUID).nullable().optional(),
  })
  .strict();
const ContactBody = z
  .object({
    name: z.string().trim().max(120).nullable(),
    notes: z.string().max(2000),
  })
  .partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, "nada para alterar");
const MessageParams = z.object({
  id: z.string().regex(UUID),
  messageId: z.string().regex(UUID),
});

export function toMessage(m: Message) {
  return {
    id: m.id,
    conversationId: m.conversationId,
    direction: m.direction,
    author: m.author,
    kind: m.kind,
    text: m.text,
    mediaId: m.mediaId,
    sendStatus: m.sendStatus,
    sendError: m.sendError,
    agentRunId: m.agentRunId,
    createdAt: m.createdAt,
  };
}

type ConversationRow = NonNullable<Awaited<ReturnType<Scoped["conversations"]["get"]>>>;
export function toConversation(c: ConversationRow) {
  return {
    id: c.id,
    inboxId: c.inboxId,
    contactId: c.contactId,
    attendantId: c.attendantId,
    state: c.state,
    handoffReason: c.handoffReason,
    lastMessageFrom: c.lastMessageFrom,
    lastActivityAt: c.lastActivityAt,
    closedAt: c.closedAt,
    createdAt: c.createdAt,
  };
}

const STATUS: Record<ActionError, number> = {
  not_found: 404,
  conversa_encerrada: 409,
  caixa_em_modo_humano: 409,
  caixa_sem_atendente: 409,
  mensagem_sem_erro: 409,
};
const failWith = (reply: FastifyReply, error: ActionError) =>
  error === "not_found" ? notFound(reply) : reply.code(STATUS[error]).send({ error });

/**
 * Conversas, contatos e execuções do bot (rulings R-AA, R-AB). Formatos no relatório da Task 6.
 */
export async function conversationRoutes(
  app: FastifyInstance,
  opts: { db: Db; pipeline: () => ApiPipelineDeps },
) {
  const { db } = opts;
  const svc = (workspaceId: string) => conversationService(opts.pipeline(), workspaceId);

  app.get("/api/conversations", async (request, reply) => {
    const query = ListQuery.safeParse(request.query);
    if (!query.success) return invalidBody(reply, issuesOf(query.error));
    const { filter, q, inboxId } = query.data;
    let cursor: ConversationCursor | undefined;
    if (query.data.cursor !== undefined) {
      const decoded = decodeCursor(query.data.cursor);
      if (!decoded) return invalidBody(reply, [{ path: "cursor", message: "inválido" }]);
      cursor = decoded;
    }
    const rows = await scoped(db, request.ctx.workspaceId).conversations.list({
      filter,
      ...(q ? { q } : {}),
      ...(inboxId ? { inboxId } : {}),
      ...(cursor ? { cursor } : {}),
      limit: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    const last = page.at(-1);
    return {
      items: page.map((r) => ({
        id: r.id,
        state: r.state,
        handoffReason: r.handoffReason,
        lastMessageFrom: r.lastMessageFrom,
        inbox: { id: r.inbox.id, title: r.inbox.name, channel: r.inbox.channel },
        contact: { id: r.contact.id, name: r.contact.name, phone: r.contact.phone },
        lastMessage: r.lastMessage,
        lastMessageAt: r.lastActivityAt,
      })),
      nextCursor: rows.length > PAGE_SIZE && last ? encodeCursor(last.cursor) : null,
    };
  });

  app.get("/api/conversations/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const query = DetailQuery.safeParse(request.query);
    if (!query.success) return invalidBody(reply, issuesOf(query.error));
    const s = scoped(db, request.ctx.workspaceId);
    const conversation = await s.conversations.get(params.data.id);
    if (!conversation) return notFound(reply);
    const [contact, inbox, rows] = await Promise.all([
      s.contacts.get(conversation.contactId),
      s.inboxes.get(conversation.inboxId),
      s.messages.listFor(conversation.id, {
        limit: MESSAGES_PAGE + 1,
        ...(query.data.before ? { before: query.data.before } : {}),
      }),
    ]);
    const hasMore = rows.length > MESSAGES_PAGE;
    const page = hasMore ? rows.slice(1) : rows;
    return {
      conversation: toConversation(conversation),
      contact: contact
        ? {
            id: contact.id,
            name: contact.name,
            phone: contact.phone,
            notes: contact.notes,
            firstSeenAt: contact.firstSeenAt,
            lastSeenAt: contact.lastSeenAt,
          }
        : null,
      inbox: inbox
        ? {
            id: inbox.id,
            title: inbox.name,
            channel: inbox.channel,
            mode: inbox.mode,
            attendantId: inbox.attendantId,
            status: inbox.status,
          }
        : null,
      messages: page.map(toMessage),
      hasMore,
    };
  });

  const action =
    (name: "assume" | "returnToBot" | "close") =>
    async (request: { params: unknown; ctx: { workspaceId: string } }, reply: FastifyReply) => {
      const params = IdParams.safeParse(request.params);
      if (!params.success) return notFound(reply);
      const result = await svc(request.ctx.workspaceId)[name](params.data.id);
      if (!result.ok) return failWith(reply, result.error);
      return toConversation(result.value);
    };
  app.post("/api/conversations/:id/assume", action("assume"));
  app.post("/api/conversations/:id/return-to-bot", action("returnToBot"));
  app.post("/api/conversations/:id/close", action("close"));

  app.post("/api/conversations/:id/messages", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const s = scoped(db, request.ctx.workspaceId);
    if (!(await s.conversations.get(params.data.id))) return notFound(reply);
    const body = ReplyBody.safeParse(request.body ?? {});
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const text = body.data.text.trim();
    const mediaId = body.data.mediaId ?? null;
    if (text.length > MAX_TEXT || (text.length === 0 && !mediaId)) {
      return invalidBody(reply, [{ path: "text", message: `de 1 a ${MAX_TEXT} caracteres` }]);
    }
    const result = await svc(request.ctx.workspaceId).reply(params.data.id, { text, mediaId });
    if (!result.ok) return failWith(reply, result.error);
    return reply.code(201).send(toMessage(result.value));
  });

  app.post("/api/conversations/:id/messages/:messageId/retry", async (request, reply) => {
    const params = MessageParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const result = await svc(request.ctx.workspaceId).retry(params.data.id, params.data.messageId);
    if (!result.ok) return failWith(reply, result.error);
    return toMessage(result.value);
  });

  app.patch("/api/contacts/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const s = scoped(db, request.ctx.workspaceId);
    if (!(await s.contacts.get(params.data.id))) return notFound(reply);
    const body = ContactBody.safeParse(request.body ?? {});
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const { name, notes } = body.data;
    const updated = await s.contacts.update(params.data.id, {
      ...(name !== undefined ? { name: name === "" ? null : name } : {}),
      ...(notes !== undefined ? { notes } : {}),
    });
    if (!updated) return notFound(reply);
    return {
      id: updated.id,
      name: updated.name,
      phone: updated.phone,
      notes: updated.notes,
      firstSeenAt: updated.firstSeenAt,
      lastSeenAt: updated.lastSeenAt,
    };
  });

  /** Registro do turno do bot com os passos saneados (R-AF); execução antiga → `steps: null`. */
  app.get("/api/runs/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const run = await scoped(db, request.ctx.workspaceId).runs.get(params.data.id);
    if (!run) return notFound(reply);
    return {
      id: run.id,
      conversationId: run.conversationId,
      attendantId: run.attendantId,
      attendantVersionId: run.attendantVersionId,
      providerKind: run.providerKind,
      billing: run.billing,
      model: run.model,
      status: run.status,
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
      durationMs: run.durationMs,
      error: run.error,
      skippedReason: run.skippedReason,
      steps: run.steps ?? null,
      createdAt: run.createdAt,
    };
  });
}
