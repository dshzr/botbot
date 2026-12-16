import { type createProvider, ProviderConfigError } from "@botbot/agent";
import { decryptSecret, type MasterKeys } from "@botbot/core";
import { type AssistantAttachment, type Db, scoped } from "@botbot/db";
import { extractText } from "@botbot/knowledge";
import multipart from "@fastify/multipart";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Env } from "../env.ts";
import { isInternalRequest } from "../plugins/session.ts";
import type { CopilotAccess } from "../services/copilot/access.ts";
import {
  type BuiltProvider,
  type CopilotEmit,
  type CopilotRunner,
  createCopilotRunner,
  type OwnerSession,
} from "../services/copilot/runner.ts";
import type { InternalSessions } from "../services/copilot-tools/inject.ts";
import type { CopilotTool } from "../services/copilot-tools/types.ts";
import { IdParams, invalidBody, issuesOf, notFound, UUID } from "./common.ts";

export const COPILOT_MAX_FILES = 5;
export const COPILOT_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Texto de cada anexo guardado e enviado ao modelo (o resto é cortado, com aviso). */
export const COPILOT_MAX_ATTACHMENT_CHARS = 60_000;
const MAX_TEXT = 20_000;
const DEFAULT_TITLE = "Nova conversa";

const TurnBody = z.object({
  text: z.string().max(MAX_TEXT).default(""),
  providerId: z.string().regex(UUID, "provedor inválido"),
  model: z.string().trim().min(1).max(200),
});

const AnswerBody = z.object({
  pendingId: z.string().regex(UUID),
  kind: z.enum(["confirmar", "cancelar", "resposta", "segredo_ok"]),
  text: z.string().max(MAX_TEXT).optional(),
});

const NewThread = z.object({ title: z.string().trim().min(1).max(120).optional() });

export type CopilotRoutesOptions = {
  db: Db;
  keys: MasterKeys;
  env: Env;
  createProvider: typeof createProvider;
  sessions: InternalSessions;
  /** Fetch protegido do `ler_site` (testes liberam o servidor local). */
  webFetch?: typeof fetch;
  catalog: readonly CopilotTool[];
  emit: CopilotEmit;
  access: CopilotAccess;
  maxToolCalls?: number;
  timeoutMs?: number;
  /** Recebe o runner criado (testes esperam os turnos terminarem). */
  onRunner?: (runner: CopilotRunner) => void;
};

class AttachmentError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function toAttachment(file: {
  filename: string;
  mimetype: string;
  bytes: Buffer;
}): Promise<AssistantAttachment> {
  let text: string;
  try {
    const sections = await extractText({
      bytes: file.bytes,
      mediaType: file.mimetype,
      filename: file.filename,
    });
    text = sections.map((s) => s.text).join("\n\n");
  } catch (err) {
    const code = (err as { code?: unknown; message?: unknown }).code ?? (err as Error).message;
    throw new AttachmentError(415, typeof code === "string" ? code : "tipo_nao_suportado");
  }
  const chars = text.length;
  if (chars > COPILOT_MAX_ATTACHMENT_CHARS) {
    text = `${text.slice(0, COPILOT_MAX_ATTACHMENT_CHARS)}\n[… anexo cortado: ${chars} caracteres no total]`;
  }
  return {
    name: file.filename.slice(0, 200) || "anexo",
    mediaType: file.mimetype.slice(0, 100),
    size: file.bytes.length,
    chars,
    text,
  };
}

/** Lê o turno multipart: campos `text`, `providerId`, `model` e até 5 arquivos `files`. */
async function readMultipart(request: FastifyRequest) {
  const fields: Record<string, string> = {};
  const attachments: AssistantAttachment[] = [];
  for await (const part of request.parts()) {
    if (part.type === "file") {
      if (attachments.length >= COPILOT_MAX_FILES) {
        await part.toBuffer().catch(() => {});
        throw new AttachmentError(413, "anexos_demais");
      }
      const bytes = await part.toBuffer();
      if (part.file.truncated) throw new AttachmentError(413, "arquivo_grande_demais");
      attachments.push(
        await toAttachment({ filename: part.filename, mimetype: part.mimetype, bytes }),
      );
    } else if (typeof part.value === "string") {
      fields[part.fieldname] = part.value;
    }
  }
  return { fields, attachments };
}

/**
 * Copiloto do dono (Plano 8). Só o dono (403 para qualquer outro papel e para as ferramentas,
 * que nunca chamam o próprio Copiloto). Os eventos saem pelo `/api/ws` só para os sockets do
 * dono: `copilot.delta`, `copilot.step`, `copilot.pending`, `copilot.done`.
 */
export async function copilotRoutes(app: FastifyInstance, opts: CopilotRoutesOptions) {
  const { db, keys, env } = opts;

  async function buildProvider(
    workspaceId: string,
    providerId: string,
  ): Promise<BuiltProvider | null> {
    if (!UUID.test(providerId)) return null;
    const row = await scoped(db, workspaceId).providers.get(providerId);
    if (!row) return null;
    const secret = row.secretEnc ? decryptSecret(row.secretEnc, keys) : null;
    try {
      const provider = opts.createProvider(
        { id: row.id, workspaceId: row.workspaceId, kind: row.kind, baseUrl: row.baseUrl, secret },
        {
          nodeEnv: env.NODE_ENV,
          dataDir: env.BOTBOT_DATA_DIR,
          ...(env.CLAUDE_BIN ? { claudeBin: env.CLAUDE_BIN } : {}),
          ...(env.CODEX_BIN ? { codexBin: env.CODEX_BIN } : {}),
        },
      );
      return { provider, secret };
    } catch (err) {
      if (err instanceof ProviderConfigError) return null;
      throw err;
    }
  }

  const runner = createCopilotRunner({
    app,
    db,
    log: app.log,
    sessions: opts.sessions,
    ...(opts.webFetch ? { webFetch: opts.webFetch } : {}),
    catalog: opts.catalog,
    buildProvider,
    emit: opts.emit,
    access: opts.access,
    ...(opts.maxToolCalls !== undefined ? { maxToolCalls: opts.maxToolCalls } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  });
  opts.onRunner?.(runner);
  app.addHook("onClose", async () => runner.shutdown());

  const owner = (request: FastifyRequest): OwnerSession => ({
    ctx: request.ctx,
    identity: request.identity,
  });
  const repo = (request: FastifyRequest) => scoped(db, request.ctx.workspaceId).copilot;

  /** Conversa do dono no workspace (id inválido ou de outro → 404). */
  async function threadOf(request: FastifyRequest, reply: FastifyReply) {
    const params = IdParams.safeParse(request.params);
    if (!params.success) {
      notFound(reply);
      return null;
    }
    const thread = await repo(request).threads.get(params.data.id);
    if (!thread || thread.userId !== request.ctx.userId) {
      notFound(reply);
      return null;
    }
    return thread;
  }

  await app.register(async (scope) => {
    // P8-1: só o dono; as ferramentas (sessão interna) nunca entram aqui.
    scope.addHook("preHandler", async (request, reply) => {
      if (request.ctx?.role !== "owner" || isInternalRequest(request)) {
        return reply.code(403).send({ error: "forbidden" });
      }
    });
    await scope.register(multipart, {
      throwFileSizeLimit: false,
      limits: {
        fileSize: COPILOT_MAX_FILE_BYTES,
        files: COPILOT_MAX_FILES + 1,
        fields: 10,
        parts: 20,
        fieldSize: MAX_TEXT * 4,
      },
    });

    // P8-12: ativação pelo dono (credencial interna `kind:"copilot"`, do T2).
    const statusView = (st: { enabled: boolean; enabledAt: Date | null }) => ({
      enabled: st.enabled,
      enabledAt: st.enabledAt ? st.enabledAt.toISOString() : null,
    });
    scope.get("/api/copilot/status", async (request) =>
      statusView(await opts.access.status(request.ctx.workspaceId, request.ctx.userId)),
    );
    scope.post("/api/copilot/enable", async (request) => {
      await opts.access.enable(request.ctx.workspaceId, request.ctx.userId);
      return { enabled: true };
    });
    scope.post("/api/copilot/disable", async (request) => {
      await opts.access.disable(request.ctx.workspaceId, request.ctx.userId);
      await runner.stopWorkspace(request.ctx.workspaceId);
      return { enabled: false };
    });

    /** Conversas e turnos só com o Copiloto ativo (Parar e apagar continuam livres). */
    const GATED = /^\/api\/copilot\/threads(?:\/[^/]+(?:\/(?:turn|answer))?)?$/;
    scope.addHook("preHandler", async (request, reply) => {
      if (reply.sent) return;
      const route = request.routeOptions.url ?? "";
      if (!GATED.test(route) || request.method === "DELETE") return;
      const st = await opts.access.status(request.ctx.workspaceId, request.ctx.userId);
      if (!st.enabled) return reply.code(409).send({ error: "copiloto_desativado" });
    });

    scope.get("/api/copilot/threads", async (request) => {
      const threads = await repo(request).threads.list(request.ctx.userId);
      return {
        threads: threads.map((t) => ({ id: t.id, title: t.title, updatedAt: t.updatedAt })),
      };
    });

    scope.post("/api/copilot/threads", async (request, reply) => {
      const body = NewThread.safeParse(request.body ?? {});
      if (!body.success) return invalidBody(reply, issuesOf(body.error));
      const thread = await repo(request).threads.create({
        userId: request.ctx.userId,
        title: body.data.title ?? DEFAULT_TITLE,
      });
      return reply.code(201).send({ thread: threadView(thread) });
    });

    scope.get("/api/copilot/threads/:id", async (request, reply) => {
      const thread = await threadOf(request, reply);
      if (!thread) return;
      const r = repo(request);
      const [messages, steps, pending] = await Promise.all([
        r.messages.list(thread.id),
        r.steps.listForThread(thread.id),
        r.pending.listForThread(thread.id),
      ]);
      return {
        thread: { ...threadView(thread), running: runner.busy(thread.id) },
        messages: messages
          .filter((m) => m.role !== "sistema")
          .map((m) => {
            const mine = pending.filter((p) => p.messageId === m.id);
            const last = mine[mine.length - 1];
            return {
              id: m.id,
              role: m.role,
              text: m.text,
              createdAt: m.createdAt,
              // O texto extraído do anexo não sai daqui.
              attachments: m.attachments.map((a) => ({
                name: a.name,
                mediaType: a.mediaType,
                size: a.size,
                chars: a.chars,
              })),
              steps: steps
                .filter((s) => s.messageId === m.id)
                .map((s) => ({
                  id: s.id,
                  tool: s.tool,
                  title: s.title,
                  status: s.status,
                  link: s.link,
                  summary: s.summary,
                })),
              pending: last
                ? {
                    id: last.id,
                    kind: last.kind,
                    status: last.status,
                    ...(last.payload as Record<string, unknown>),
                  }
                : null,
            };
          }),
      };
    });

    scope.delete("/api/copilot/threads/:id", async (request, reply) => {
      const thread = await threadOf(request, reply);
      if (!thread) return;
      await runner.stop(request.ctx.workspaceId, thread.id);
      await runner.idle();
      await repo(request).threads.remove(thread.id);
      return reply.code(204).send();
    });

    scope.post(
      "/api/copilot/threads/:id/turn",
      { config: { allowMultipart: true } },
      async (request, reply) => {
        const thread = await threadOf(request, reply);
        if (!thread) return;
        if (runner.busy(thread.id)) return reply.code(409).send({ error: "copiloto_ocupado" });
        let raw: unknown = request.body;
        let attachments: AssistantAttachment[] = [];
        if (request.isMultipart()) {
          try {
            const parsed = await readMultipart(request);
            raw = parsed.fields;
            attachments = parsed.attachments;
          } catch (err) {
            if (err instanceof AttachmentError) {
              return reply.code(err.status).send({ error: err.code });
            }
            throw err;
          }
        }
        const body = TurnBody.safeParse(raw ?? {});
        if (!body.success) {
          if (body.error.issues.some((i) => i.path[0] === "providerId")) {
            return reply.code(400).send({ error: "provedor_invalido" });
          }
          return invalidBody(reply, issuesOf(body.error));
        }
        if (!body.data.text.trim() && attachments.length === 0) {
          return invalidBody(reply, [{ path: "text", message: "obrigatório" }]);
        }
        const outcome = await runner.startTurn(owner(request), thread.id, {
          ...body.data,
          attachments,
        });
        if (outcome === "busy") return reply.code(409).send({ error: "copiloto_ocupado" });
        if (outcome === "provider_invalid") {
          return reply.code(400).send({ error: "provedor_invalido" });
        }
        return reply.code(202).send({ turnId: thread.id });
      },
    );

    scope.post("/api/copilot/threads/:id/stop", async (request, reply) => {
      const thread = await threadOf(request, reply);
      if (!thread) return;
      await runner.stop(request.ctx.workspaceId, thread.id);
      return reply.code(202).send({});
    });

    scope.post("/api/copilot/threads/:id/answer", async (request, reply) => {
      const thread = await threadOf(request, reply);
      if (!thread) return;
      const body = AnswerBody.safeParse(request.body);
      if (!body.success) return invalidBody(reply, issuesOf(body.error));
      const outcome = await runner.answer(owner(request), thread.id, {
        pendingId: body.data.pendingId,
        kind: body.data.kind,
        ...(body.data.text !== undefined ? { text: body.data.text } : {}),
      });
      switch (outcome) {
        case "ok":
          return reply.code(202).send({});
        case "busy":
          return reply.code(409).send({ error: "copiloto_ocupado" });
        case "not_found":
          return notFound(reply);
        case "closed":
          return reply.code(409).send({ error: "pendencia_fechada" });
        case "invalid_kind":
          return reply.code(400).send({ error: "resposta_invalida" });
        case "secret_missing":
          return reply.code(400).send({ error: "segredo_ausente" });
        case "provider_invalid":
          return reply.code(400).send({ error: "provedor_invalido" });
      }
    });
  });
}

function threadView(t: {
  id: string;
  title: string;
  updatedAt: Date;
  providerId: string | null;
  model: string | null;
}) {
  return {
    id: t.id,
    title: t.title,
    updatedAt: t.updatedAt,
    providerId: t.providerId,
    model: t.model,
  };
}
