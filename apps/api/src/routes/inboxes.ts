import { emit } from "@botbot/channels";
import {
  type Db,
  INBOX_MODES,
  INBOX_STATUSES,
  type InboxConfig,
  type InboxSchedule,
  type inboxes,
  isUniqueViolation,
  scoped,
  WHATSAPP_AUDIENCES,
  WHATSAPP_DEFAULTS,
  WHATSAPP_SERVICE_FIELDS,
} from "@botbot/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { type ApiPipelineDeps, conversationService } from "../services/conversations.ts";
import { IdParams, invalidBody, issuesOf, notFound, UUID } from "./common.ts";

type Inbox = typeof inboxes.$inferSelect;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const Range = z
  .object({
    start: z.string().regex(HHMM, "use HH:MM"),
    end: z.string().refine((v) => HHMM.test(v) || v === "24:00", "use HH:MM (24:00 só no fim)"),
  })
  .strict()
  .refine((r) => r.start !== r.end, "faixa sem duração");
const DayRanges = z.array(Range).max(10).optional();
/** Formato da Task 2: dia 0 (domingo) a 6 → faixas; faixa que cruza a meia-noite vale. */
const Schedule = z
  .object({
    days: z
      .object({
        0: DayRanges,
        1: DayRanges,
        2: DayRanges,
        3: DayRanges,
        4: DayRanges,
        5: DayRanges,
        6: DayRanges,
      })
      .strict(),
  })
  .strict();

const SLUG = /^[a-z0-9-]{3,40}$/;
const MAX_DOMAINS = 20;

/** `https://Loja.com/` → `loja.com`; com porta mantém a porta. Inválido → `null`. */
export function normalizeDomain(entry: string): string | null {
  const t = entry.trim();
  if (t === "" || t.length > 253) return null;
  try {
    const url = new URL(t.includes("://") ? t : `http://${t}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      return null;
    }
    if (!/^[a-z0-9.-]+$/.test(url.hostname) || url.hostname.startsWith(".")) return null;
    return url.host.toLowerCase();
  } catch {
    return null;
  }
}

const Domains = z
  .array(z.string().max(300))
  .max(MAX_DOMAINS, `no máximo ${MAX_DOMAINS} domínios`)
  .transform((list, ctx) => {
    const out: string[] = [];
    list.forEach((d, i) => {
      const host = normalizeDomain(d);
      if (!host) ctx.addIssue({ code: "custom", path: [i], message: "domínio inválido" });
      else if (!out.includes(host)) out.push(host);
    });
    return out;
  });

const Config = z
  .object({
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/, "cor em #rgb ou #rrggbb")
      .optional(),
    position: z.enum(["left", "right"]).optional(),
    initialMessage: z.string().trim().max(500).optional(),
    allowedDomains: Domains.optional(),
    slug: z.string().regex(SLUG, "use 3 a 40 letras minúsculas, números ou hífen").optional(),
    title: z.string().trim().max(100).optional(),
    description: z.string().trim().max(500).optional(),
  })
  .strict();

/** Telefone do contrato do WhatsApp: `+`, DDI e 10 a 15 dígitos. */
export const PHONE_E164 = /^\+[1-9]\d{9,14}$/;
/** `+55 (11) 98888-7777` → `+5511988887777`: tira espaços, traços e parênteses. */
export const normalizePhone = (v: string) => v.replace(/[\s\-()]/g, "");
const MAX_PHONE_LIST = 1000;

const PhoneList = z
  .array(z.string().max(40))
  .max(MAX_PHONE_LIST, `no máximo ${MAX_PHONE_LIST} números`)
  .transform((list, ctx) => {
    const out: string[] = [];
    list.forEach((raw, i) => {
      const phone = normalizePhone(raw);
      if (!PHONE_E164.test(phone)) {
        ctx.addIssue({ code: "custom", path: [i], message: "use o formato +5511999999999" });
      } else if (out.includes(phone)) {
        ctx.addIssue({ code: "custom", path: [i], message: "número repetido" });
      } else out.push(phone);
    });
    return out;
  });

/** Config de caixa `whatsapp_qr` (os campos do serviço já saíram antes do parse). */
const WhatsappConfig = z
  .object({
    maxSendsPerHour: z.number().int().min(1).max(1000).optional(),
    staleReplyMinutes: z.number().int().min(1).max(1440).optional(),
    audience: z.enum(WHATSAPP_AUDIENCES).optional(),
    allowList: PhoneList.optional(),
    blockList: PhoneList.optional(),
  })
  .strict();

/**
 * Valida o `config` conforme o canal. No WhatsApp, `phone`, `displayName`, `status` e
 * `statusReason` são do serviço: se vierem, são ignorados. Devolve o config limpo ou os erros.
 */
function parseConfig(
  channel: Inbox["channel"],
  raw: unknown,
): { ok: true; config: InboxConfig } | { ok: false; issues: ReturnType<typeof issuesOf> } {
  if (channel === "whatsapp_qr") {
    const input =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? Object.fromEntries(
            Object.entries(raw).filter(
              ([k]) => !(WHATSAPP_SERVICE_FIELDS as readonly string[]).includes(k),
            ),
          )
        : raw;
    const parsed = WhatsappConfig.safeParse(input);
    return parsed.success
      ? { ok: true, config: parsed.data as InboxConfig }
      : { ok: false, issues: issuesOf(parsed.error, ["config"]) };
  }
  const parsed = Config.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: issuesOf(parsed.error, ["config"]) };
  const missing = checkConfig(channel, parsed.data);
  if (missing) return { ok: false, issues: [{ path: missing, message: "obrigatório" }] };
  return { ok: true, config: parsed.data };
}

const Message = z.string().trim().max(1000);
const Fields = z
  .object({
    name: z.string().trim().min(1).max(100),
    mode: z.enum(INBOX_MODES),
    attendantId: z.string().regex(UUID).nullable(),
    schedule: Schedule,
    outOfHoursMessage: Message.nullable(),
    handoffMessage: Message,
    groupingWindowMs: z.number().int().min(1000).max(30_000),
    autoReturnHours: z.number().int().min(1).max(168).nullable(),
    /** Validado à parte, conforme o canal (`parseConfig`). */
    config: z.unknown(),
  })
  .strict();
const CreateBody = Fields.partial()
  .extend({
    name: Fields.shape.name,
    channel: z.enum(["widget", "pagina_publica", "whatsapp_qr"]),
  })
  .strict();
const PatchBody = Fields.partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, "nada para alterar");

const ListQuery = z.object({
  channel: z.enum(["widget", "pagina_publica", "whatsapp_qr"]).optional(),
  mode: z.enum(INBOX_MODES).optional(),
  target: z.enum(["atendente", "humano"]).optional(),
  status: z.enum(INBOX_STATUSES).optional(),
  q: z.string().max(200).optional(),
});
const InboxIdsBody = z.object({ inboxIds: z.array(z.string()).max(500) }).strict();

/** Config conforme o canal: página pública exige `slug`; widget não guarda campos da página. */
function checkConfig(channel: Inbox["channel"], config: InboxConfig): string | null {
  if (channel === "pagina_publica" && !config.slug) return "config.slug";
  return null;
}

export function toInbox(inbox: Inbox) {
  const { workspaceId: _w, ...rest } = inbox;
  return rest;
}

/**
 * Caixas de entrada (rulings R-X, R-Y, R-Z):
 *
 * - `GET /api/inboxes?channel=&mode=&target=atendente|humano&status=ativa|encerrada&q=` → `Inbox[]`
 * - `POST /api/inboxes` → 201 `Inbox` (`whatsapp_qr`: config com os padrões e status
 *   `desconectado`; não conecta sozinho, ver `whatsapp.ts`)
 * - `GET|PATCH /api/inboxes/:id` · `POST /api/inboxes/:id/close` · `GET /api/inboxes/:id/snippet`
 * - `GET|PUT /api/attendants/:id/inboxes` (`{ inboxIds }`, lista exata)
 */
export async function inboxRoutes(
  app: FastifyInstance,
  opts: { db: Db; pipeline: () => ApiPipelineDeps; publicApiUrl: string },
) {
  const { db } = opts;
  const scriptBase = opts.publicApiUrl.replace(/\/+$/, "");

  const slugTaken = (reply: FastifyReply) => reply.code(409).send({ error: "slug_em_uso" });
  const announce = (workspaceId: string, inbox: Inbox) =>
    emit(opts.pipeline(), workspaceId, "inbox.updated", { inbox: toInbox(inbox) });

  app.get("/api/inboxes", async (request, reply) => {
    const query = ListQuery.safeParse(request.query);
    if (!query.success) return invalidBody(reply, issuesOf(query.error));
    const { target, ...rest } = query.data;
    const rows = await scoped(db, request.ctx.workspaceId).inboxes.list({
      ...rest,
      ...(target ? { destination: target } : {}),
    });
    return rows.map(toInbox);
  });

  app.post("/api/inboxes", async (request, reply) => {
    const body = CreateBody.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const { config: rawConfig = {}, ...fields } = body.data;
    const parsed = parseConfig(fields.channel, rawConfig);
    if (!parsed.ok) return invalidBody(reply, parsed.issues);
    const config: InboxConfig =
      fields.channel === "whatsapp_qr"
        ? { ...WHATSAPP_DEFAULTS, ...parsed.config, status: "desconectado" }
        : parsed.config;
    const s = scoped(db, request.ctx.workspaceId);
    if (fields.attendantId && !(await s.attendants.get(fields.attendantId))) {
      return notFound(reply);
    }
    try {
      const inbox = await s.inboxes.insert({
        ...fields,
        ...(fields.schedule ? { schedule: fields.schedule as InboxSchedule } : {}),
        config,
      });
      await announce(request.ctx.workspaceId, inbox);
      return reply.code(201).send(toInbox(inbox));
    } catch (err) {
      if (isUniqueViolation(err)) return slugTaken(reply);
      throw err;
    }
  });

  app.get("/api/inboxes/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const inbox = await scoped(db, request.ctx.workspaceId).inboxes.get(params.data.id);
    return inbox ? toInbox(inbox) : notFound(reply);
  });

  app.patch("/api/inboxes/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const s = scoped(db, request.ctx.workspaceId);
    const current = await s.inboxes.get(params.data.id);
    if (!current) return notFound(reply);
    const body = PatchBody.safeParse(request.body ?? {});
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const { config: rawConfig, ...fields } = body.data;
    let config: InboxConfig | undefined;
    if (rawConfig !== undefined) {
      const parsed = parseConfig(current.channel, rawConfig);
      if (!parsed.ok) return invalidBody(reply, parsed.issues);
      config = parsed.config;
    }
    const patch = { ...fields, ...(config ? { config } : {}) };
    if (patch.attendantId && !(await s.attendants.get(patch.attendantId))) {
      return notFound(reply);
    }
    // Caixa que já está em modo humano continua sem atendente (R-X).
    const mode = patch.mode ?? current.mode;
    try {
      const updated = await s.inboxes.update(current.id, {
        ...patch,
        ...(patch.schedule ? { schedule: patch.schedule as InboxSchedule } : {}),
        ...(mode === "humano" ? { mode, attendantId: null } : {}),
      });
      if (!updated) return notFound(reply);
      await announce(request.ctx.workspaceId, updated);
      return toInbox(updated);
    } catch (err) {
      if (isUniqueViolation(err)) return slugTaken(reply);
      throw err;
    }
  });

  app.post("/api/inboxes/:id/close", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const result = await conversationService(opts.pipeline(), request.ctx.workspaceId).closeInbox(
      params.data.id,
    );
    if (!result) return notFound(reply);
    return { ...toInbox(result.inbox), closedConversations: result.closedConversations };
  });

  app.get("/api/inboxes/:id/snippet", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const inbox = await scoped(db, request.ctx.workspaceId).inboxes.get(params.data.id);
    if (!inbox) return notFound(reply);
    if (inbox.channel !== "widget") return reply.code(400).send({ error: "canal_sem_trecho" });
    const src = `${scriptBase}/api/public/widget.js`;
    return {
      snippet: `<script src="${src}" data-botbot-inbox="${inbox.publicKey}" async></script>`,
      scriptUrl: src,
      publicKey: inbox.publicKey,
    };
  });

  app.get("/api/attendants/:id/inboxes", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const s = scoped(db, request.ctx.workspaceId);
    if (!(await s.attendants.get(params.data.id))) return notFound(reply);
    return (await s.attendantInboxes.list(params.data.id)).map(toInbox);
  });

  app.put("/api/attendants/:id/inboxes", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const workspaceId = request.ctx.workspaceId;
    const attendantId = params.data.id;
    const s = scoped(db, workspaceId);
    if (!(await s.attendants.get(attendantId))) return notFound(reply);
    const body = InboxIdsBody.safeParse(request.body);
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const ids = [...new Set(body.data.inboxIds)];
    if (!ids.every((id) => UUID.test(id))) return notFound(reply);
    const targets: Inbox[] = [];
    for (const id of ids) {
      const inbox = await s.inboxes.get(id);
      if (!inbox) return notFound(reply);
      targets.push(inbox);
    }
    if (targets.some((i) => i.mode === "humano")) {
      return reply.code(400).send({ error: "caixa_em_modo_humano" });
    }
    const before = await s.attendantInboxes.list(attendantId);
    await db.transaction(async (tx) => {
      await scoped(tx, workspaceId).attendantInboxes.set(attendantId, ids);
    });
    const changed = new Set([...before.map((i) => i.id), ...ids]);
    for (const id of changed) {
      const inbox = await s.inboxes.get(id);
      if (inbox) await announce(workspaceId, inbox);
    }
    return (await s.attendantInboxes.list(attendantId)).map(toInbox);
  });
}
