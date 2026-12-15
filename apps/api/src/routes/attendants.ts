import { AttendantConfigSchema } from "@botbot/core";
import { ATTENDANT_STATUSES, type Db, scoped } from "@botbot/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  type AttendantDetail,
  attendantService,
  NotFoundError,
  normalizeConfigInput,
  ownsConnectorTools,
  parseStoredConfig,
} from "../services/attendants.ts";
import { IdParams, invalidBody, issuesOf, notFound, UUID } from "./common.ts";

const Name = z.string().trim().min(1).max(100);
const AvatarUrl = z.url({ protocol: /^https?$/ }).max(2000);

const CreateBody = z.object({ name: Name });

const PutBody = z.object({
  name: Name.optional(),
  avatarUrl: AvatarUrl.nullable().optional(),
  status: z.enum(ATTENDANT_STATUSES).optional(),
  config: z.unknown(),
});

const BulkBody = z.object({
  ids: z.array(z.string().max(100)).max(500),
  action: z.enum(["pause", "activate", "delete"]),
});

const ListQuery = z.object({ q: z.string().max(200).optional() });

const VersionParams = z.object({ id: z.string().regex(UUID), versionId: z.string().regex(UUID) });

function toSummary(a: AttendantDetail["attendant"]) {
  return {
    id: a.id,
    name: a.name,
    avatarUrl: a.avatarUrl,
    status: a.status,
    lastMessageAt: a.lastMessageAt,
  };
}

function toDetail({ attendant, config, version }: AttendantDetail) {
  return {
    ...toSummary(attendant),
    createdAt: attendant.createdAt,
    updatedAt: attendant.updatedAt,
    config,
    version: { id: version.id, number: version.number },
  };
}

export async function attendantRoutes(app: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;
  const service = (workspaceId: string) => attendantService(db, workspaceId);

  app.get("/api/attendants", async (request) => {
    const query = ListQuery.safeParse(request.query);
    const rows = await service(request.ctx.workspaceId).list(
      query.success ? query.data.q : undefined,
    );
    return rows.map(toSummary);
  });

  app.post("/api/attendants", async (request, reply) => {
    const parsed = CreateBody.safeParse(request.body);
    if (!parsed.success) return invalidBody(reply, issuesOf(parsed.error));
    const detail = await service(request.ctx.workspaceId).create(
      parsed.data.name,
      request.ctx.userId,
    );
    return reply.code(201).send(toDetail(detail));
  });

  // Ações em lote: registrada antes de `/:id` só por clareza (o roteador já prioriza a estática).
  app.post("/api/attendants/bulk", async (request, reply) => {
    const parsed = BulkBody.safeParse(request.body);
    if (!parsed.success) return invalidBody(reply, issuesOf(parsed.error));
    const ids = parsed.data.ids.filter((id) => UUID.test(id));
    const affected = await service(request.ctx.workspaceId).bulk(ids, parsed.data.action);
    return { affected };
  });

  app.get("/api/attendants/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const detail = await service(request.ctx.workspaceId).get(params.data.id);
    return detail ? toDetail(detail) : notFound(reply);
  });

  app.put("/api/attendants/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const svc = service(request.ctx.workspaceId);
    if (!(await svc.exists(params.data.id))) return notFound(reply);

    const body = PutBody.safeParse(request.body ?? {});
    if (!body.success) return invalidBody(reply, issuesOf(body.error));
    const { config: rawConfig, ...fields } = body.data;
    if (rawConfig === undefined) {
      return invalidBody(reply, [{ path: "config", message: "obrigatório" }]);
    }
    const config = AttendantConfigSchema.safeParse(normalizeConfigInput(rawConfig));
    if (!config.success) return invalidBody(reply, issuesOf(config.error));

    // Só FAQs deste workspace (não UUID também é recusado, sem ir ao banco).
    const faqIds = [...new Set(config.data.knowledge.faqIds)];
    if (faqIds.length > 0) {
      const owned = faqIds.every((id) => UUID.test(id))
        ? await scoped(db, request.ctx.workspaceId).faqs.ownedIds(faqIds)
        : [];
      if (owned.length !== faqIds.length) {
        return reply.code(400).send({ error: "faq_invalido" });
      }
    }
    // Ferramentas de conector: só deste workspace (inexistente ou alheia → 400).
    const toolIds = config.data.tools.connectorToolIds;
    if (!(await ownsConnectorTools(db, request.ctx.workspaceId, toolIds))) {
      return reply.code(400).send({ error: "ferramenta_invalida" });
    }

    const patch: Parameters<typeof svc.update>[3] = {};
    if (fields.name !== undefined) patch.name = fields.name;
    if (fields.avatarUrl !== undefined) patch.avatarUrl = fields.avatarUrl;
    if (fields.status !== undefined) patch.status = fields.status;
    try {
      const detail = await svc.update(params.data.id, config.data, request.ctx.userId, patch);
      return toDetail(detail);
    } catch (err) {
      // Removido entre a checagem e a gravação.
      if (err instanceof NotFoundError) return notFound(reply);
      throw err;
    }
  });

  app.get("/api/attendants/:id/versions", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const svc = service(request.ctx.workspaceId);
    if (!(await svc.exists(params.data.id))) return notFound(reply);
    const rows = await svc.versions(params.data.id);
    return rows.map((v) => ({
      id: v.id,
      number: v.number,
      config: parseStoredConfig(v.config),
      createdBy: v.createdBy,
      createdAt: v.createdAt,
    }));
  });

  app.post("/api/attendants/:id/versions/:versionId/restore", async (request, reply) => {
    const params = VersionParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const svc = service(request.ctx.workspaceId);
    if (!(await svc.exists(params.data.id))) return notFound(reply);
    try {
      const detail = await svc.restore(params.data.id, params.data.versionId, request.ctx.userId);
      return reply.code(201).send(toDetail(detail));
    } catch (err) {
      if (err instanceof NotFoundError) return notFound(reply);
      throw err;
    }
  });

  app.delete("/api/attendants/:id", async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const row = await service(request.ctx.workspaceId).remove(params.data.id);
    return row ? reply.code(204).send() : notFound(reply);
  });
}
