import type { FastifyInstance } from "fastify";
import { AUTH_BASE_PATH, type Auth } from "../auth.ts";
import type { Env } from "../env.ts";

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
        if (value === undefined) continue;
        for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v);
      }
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
