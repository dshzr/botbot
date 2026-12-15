import { isAllowedPublicOrigin, isVisitorToken, visitorExternalId } from "@botbot/core";
import { type Db, getByPublicKey, type PublicInbox } from "@botbot/db";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type { Hub } from "../realtime/hub.ts";

/** Códigos de fechamento próprios (faixa 4000–4999 da RFC 6455). */
export const WS_CLOSE = {
  /** Sem `{ type: "auth", token }` válido no primeiro quadro, ou fora do prazo. */
  auth: 4001,
  /** Sockets demais do mesmo visitante ou do mesmo IP. */
  limit: 4029,
  /** Falha ao abrir a inscrição de eventos. */
  unavailable: 1011,
} as const;

export type WsRoutesOptions = {
  db: Db;
  hub: Hub;
  webUrl: string;
  /** Prazo para o quadro de auth do visitante (padrão 5 s). */
  authTimeoutMs?: number;
};

/**
 * Tempo real.
 *
 * `GET /api/ws` (painel): exige sessão (hook global de sessão, 401) e `Origin` igual ao WEB_URL
 * (403), antes do upgrade. Recebe `{ type: "ready" }` quando a inscrição está ativa e depois
 * todos os eventos do workspace no formato `{ type, workspaceId, payload }`.
 *
 * `GET /api/public/ws?inbox=<publicKey>` (visitante, `config.public`): caixa ativa (404),
 * `Origin` pela regra da caixa (403) e limite por IP (429), antes do upgrade. O primeiro quadro
 * precisa ser `{ "type": "auth", "token": "<token>" }` em até 5 s (senão fecha com 4001); depois
 * chega `{ type: "ready" }` e só `{ type: "message", payload }` das conversas daquele visitante.
 * Quadros depois do auth são ignorados (mensagens vão pela rota HTTP). O cookie do painel não é
 * lido aqui.
 */
export const wsRoutes: FastifyPluginAsync<WsRoutesOptions> = async (app, opts) => {
  const { db, hub } = opts;
  const webOrigin = new URL(opts.webUrl).origin;
  const authTimeoutMs = opts.authTimeoutMs ?? 5_000;
  /** Caixa achada no `preValidation` da rota pública, usada no handler. */
  const inboxOf = new WeakMap<FastifyRequest, PublicInbox>();

  app.get(
    "/api/ws",
    {
      websocket: true,
      preValidation: async (request, reply) => {
        if (request.headers.origin !== webOrigin) {
          return reply.code(403).send({ error: "bad_origin" });
        }
      },
    },
    async (socket, request) => {
      const { workspaceId, role } = request.ctx;
      try {
        await hub.addPanel(socket, workspaceId, role);
      } catch (err) {
        request.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "tempo real indisponível",
        );
        socket.close(WS_CLOSE.unavailable, "indisponivel");
      }
    },
  );

  app.get<{ Querystring: { inbox?: string } }>(
    "/api/public/ws",
    {
      websocket: true,
      config: { public: true },
      preValidation: async (request, reply) => {
        const key = request.query.inbox;
        if (typeof key !== "string" || key.length === 0 || key.length > 128) {
          return reply.code(400).send({ error: "inbox_required" });
        }
        const inbox = await getByPublicKey(db, key);
        if (!inbox) return reply.code(404).send({ error: "inbox_not_found" });
        const allowed = isAllowedPublicOrigin({
          origin: request.headers.origin,
          channel: inbox.channel,
          allowedDomains: inbox.config.allowedDomains,
          webUrl: opts.webUrl,
        });
        if (!allowed) return reply.code(403).send({ error: "bad_origin" });
        if (hub.ipFull(request.ip)) return reply.code(429).send({ error: "too_many_sockets" });
        inboxOf.set(request, inbox);
      },
    },
    (socket, request) => {
      const inbox = inboxOf.get(request);
      if (!inbox || !hub.holdIp(socket, request.ip)) {
        socket.close(WS_CLOSE.limit, "limite");
        return;
      }
      const timer = setTimeout(() => socket.close(WS_CLOSE.auth, "auth"), authTimeoutMs);
      socket.once("close", () => clearTimeout(timer));
      // Só o primeiro quadro conta; os outros ficam sem ouvinte (ignorados).
      socket.once("message", (raw, isBinary) => {
        clearTimeout(timer);
        let token: unknown;
        try {
          const frame = isBinary ? null : (JSON.parse(String(raw)) as Record<string, unknown>);
          token = frame?.type === "auth" ? frame.token : undefined;
        } catch {
          token = undefined;
        }
        if (!isVisitorToken(token)) {
          socket.close(WS_CLOSE.auth, "auth");
          return;
        }
        const who = {
          workspaceId: inbox.workspaceId,
          inboxId: inbox.id,
          externalId: visitorExternalId(token),
        };
        hub.addVisitor(socket, who).then(
          (result) => {
            if (result === "limit") socket.close(WS_CLOSE.limit, "limite");
          },
          (err: unknown) => {
            request.log.warn(
              { errorType: err instanceof Error ? err.name : typeof err },
              "tempo real indisponível",
            );
            socket.close(WS_CLOSE.unavailable, "indisponivel");
          },
        );
      });
    },
  );
};
