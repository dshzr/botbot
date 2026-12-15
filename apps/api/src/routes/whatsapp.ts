import { type Db, scoped } from "@botbot/db";
import {
  DEFAULT_WHATSAPP_COMMANDS_CHANNEL,
  publishWhatsappCommand,
  type WhatsappCommand,
} from "@botbot/queue";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { type ApiPipelineDeps, conversationService } from "../services/conversations.ts";
import { IdParams, notFound } from "./common.ts";
import { normalizePhone, PHONE_E164 } from "./inboxes.ts";

const telefoneInvalido = (reply: FastifyReply) =>
  reply.code(400).send({ error: "telefone_invalido" });

/** `{ phone }` com espaços, traços e parênteses tolerados; devolve o E.164 ou `null`. */
function phoneOf(body: unknown, key: string): string | null {
  const raw = (body as Record<string, unknown> | null)?.[key];
  if (typeof raw !== "string") return null;
  const phone = normalizePhone(raw);
  return PHONE_E164.test(phone) ? phone : null;
}

/**
 * Conexão das caixas `whatsapp_qr`. As rotas só publicam o comando no Valkey; o serviço
 * `whatsapp` faz o trabalho e avisa pelo WebSocket (`whatsapp.qr`, `whatsapp.pairing_code` e
 * `inbox.updated` com `config.status`/`phone`/`displayName`/`statusReason`).
 *
 * - `POST /api/inboxes/:id/whatsapp/connect` → 202 `{ ok: true }`
 * - `POST /api/inboxes/:id/whatsapp/pair` `{ phone }` (E.164) → 202 · 400 `telefone_invalido`
 * - `POST /api/inboxes/:id/whatsapp/disconnect` → 202
 * - `POST /api/inboxes/:id/whatsapp/logout` → 202; também encerra a caixa (como o `close`)
 *
 * Erros: 404 (inexistente ou de outro workspace), 409 `canal_errado` (não é `whatsapp_qr`),
 * 409 `caixa_encerrada` (connect/pair em caixa encerrada).
 *
 * Com `testChannel` (só `WHATSAPP_FAKE_SOCKET=1` + `NODE_ENV=test`), também o harness do E2E:
 * - `POST /api/test/whatsapp/:id/scan` `{ phone, name? }` → 202 (simula a leitura do QR)
 * - `POST /api/test/whatsapp/:id/inbound` `{ from, text, name? }` → 202 (mensagem de um contato)
 */
export async function whatsappRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    pipeline: () => ApiPipelineDeps;
    commandsChannel?: string;
    /** Liga as rotas de teste; ausente = elas não existem. */
    testChannel?: string;
  },
) {
  const { db } = opts;
  const commandsChannel = opts.commandsChannel ?? DEFAULT_WHATSAPP_COMMANDS_CHANNEL;

  /** Caixa do workspace e `whatsapp_qr`; senão já respondeu (404/409) e devolve `null`. */
  async function whatsappInbox(request: FastifyRequest, reply: FastifyReply) {
    const params = IdParams.safeParse(request.params);
    if (!params.success) {
      notFound(reply);
      return null;
    }
    const inbox = await scoped(db, request.ctx.workspaceId).inboxes.get(params.data.id);
    if (!inbox) {
      notFound(reply);
      return null;
    }
    if (inbox.channel !== "whatsapp_qr") {
      reply.code(409).send({ error: "canal_errado" });
      return null;
    }
    return inbox;
  }

  const publish = (command: WhatsappCommand) =>
    publishWhatsappCommand(opts.pipeline().valkey, command, commandsChannel);

  const accepted = (reply: FastifyReply) => reply.code(202).send({ ok: true });

  app.post("/api/inboxes/:id/whatsapp/connect", async (request, reply) => {
    const inbox = await whatsappInbox(request, reply);
    if (!inbox) return reply;
    if (inbox.status === "encerrada") return reply.code(409).send({ error: "caixa_encerrada" });
    await publish({ type: "connect", workspaceId: inbox.workspaceId, inboxId: inbox.id });
    return accepted(reply);
  });

  app.post("/api/inboxes/:id/whatsapp/pair", async (request, reply) => {
    const inbox = await whatsappInbox(request, reply);
    if (!inbox) return reply;
    const phone = phoneOf(request.body, "phone");
    if (!phone) return telefoneInvalido(reply);
    if (inbox.status === "encerrada") return reply.code(409).send({ error: "caixa_encerrada" });
    await publish({ type: "pair", workspaceId: inbox.workspaceId, inboxId: inbox.id, phone });
    return accepted(reply);
  });

  app.post("/api/inboxes/:id/whatsapp/disconnect", async (request, reply) => {
    const inbox = await whatsappInbox(request, reply);
    if (!inbox) return reply;
    await publish({ type: "disconnect", workspaceId: inbox.workspaceId, inboxId: inbox.id });
    return accepted(reply);
  });

  app.post("/api/inboxes/:id/whatsapp/logout", async (request, reply) => {
    const inbox = await whatsappInbox(request, reply);
    if (!inbox) return reply;
    // Encerra primeiro (nada novo entra na caixa), depois manda o serviço sair do WhatsApp.
    await conversationService(opts.pipeline(), request.ctx.workspaceId).closeInbox(inbox.id);
    await publish({ type: "logout", workspaceId: inbox.workspaceId, inboxId: inbox.id });
    return accepted(reply);
  });

  const testChannel = opts.testChannel;
  if (!testChannel) return;

  const InboundBody = z.object({
    text: z.string().trim().min(1).max(4000),
    name: z.string().trim().min(1).max(100).optional(),
  });
  const ScanBody = z.object({ name: z.string().trim().min(1).max(100).optional() });

  app.post("/api/test/whatsapp/:id/scan", async (request, reply) => {
    const inbox = await whatsappInbox(request, reply);
    if (!inbox) return reply;
    const phone = phoneOf(request.body, "phone");
    if (!phone) return telefoneInvalido(reply);
    const body = ScanBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    await opts.pipeline().valkey.publish(
      testChannel,
      JSON.stringify({
        type: "scan",
        workspaceId: inbox.workspaceId,
        inboxId: inbox.id,
        phone,
        ...(body.data.name ? { name: body.data.name } : {}),
      }),
    );
    return accepted(reply);
  });

  app.post("/api/test/whatsapp/:id/inbound", async (request, reply) => {
    const inbox = await whatsappInbox(request, reply);
    if (!inbox) return reply;
    const from = phoneOf(request.body, "from");
    if (!from) return telefoneInvalido(reply);
    const body = InboundBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    await opts.pipeline().valkey.publish(
      testChannel,
      JSON.stringify({
        type: "inbound",
        workspaceId: inbox.workspaceId,
        inboxId: inbox.id,
        from,
        text: body.data.text,
        ...(body.data.name ? { name: body.data.name } : {}),
      }),
    );
    return accepted(reply);
  });
}
