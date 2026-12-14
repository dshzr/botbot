import type { FastifyInstance } from "fastify";
import { AUTH_BASE_PATH, type Auth } from "../auth.ts";
import type { Env } from "../env.ts";

/**
 * Headers do cliente que não vão para o Better Auth: hop-by-hop, os que descrevem a conexão
 * original (o corpo é reserializado) e os de IP, que o cliente poderia forjar para escapar do
 * rate limit. O IP vai em `x-forwarded-for` a partir de `request.ip` (que só considera proxy
 * quando `TRUST_PROXY` está ligado).
 */
const DROPPED_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
  "forwarded",
]);

/** Repassa `/api/auth/*` para o handler web (Request/Response) do Better Auth. */
export async function authRoutes(app: FastifyInstance, opts: { auth: Auth; env: Env }) {
  const { auth, env } = opts;
  app.route({
    method: ["GET", "POST"],
    url: `${AUTH_BASE_PATH}/*`,
    config: { public: true },
    async handler(request, reply) {
      // Base fixa (API_URL), nunca o header Host do cliente.
      const url = new URL(request.url, env.API_URL);
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (value === undefined || DROPPED_HEADERS.has(key.toLowerCase())) continue;
        for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v);
      }
      headers.set("x-forwarded-for", request.ip);

      const hasBody = request.method !== "GET" && request.body !== undefined;
      const response = await auth.handler(
        new Request(url, {
          method: request.method,
          headers,
          body: hasBody ? JSON.stringify(request.body) : undefined,
        }),
      );

      reply.status(response.status);
      for (const [key, value] of response.headers) {
        if (key.toLowerCase() !== "set-cookie") reply.header(key, value);
      }
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) reply.header("set-cookie", cookies);
      return reply.send(response.body ? await response.text() : null);
    },
  });
}
