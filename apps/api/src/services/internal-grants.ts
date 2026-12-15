import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";

/** Cabeçalho do pedido interno (`app.inject`): nunca vem de fora com valor válido. */
export const INTERNAL_GRANT_HEADER = "x-botbot-grant";

export type InternalGrant = { userId: string; workspaceId: string };

/**
 * Passes internos de uso único por execução: o MCP do Botbot (e quem mais rodar uma ferramenta do
 * catálogo sem cookie) chama as rotas do painel por `app.inject` como o usuário dono da credencial.
 * O valor é aleatório (32 bytes), vive só na memória deste processo e some ao fim da execução; o
 * plugin de sessão confere o vínculo (usuário ainda membro do MESMO workspace) a cada pedido.
 */
export function createInternalGrants() {
  const grants = new Map<string, InternalGrant>();
  return {
    issue(grant: InternalGrant): string {
      const key = randomBytes(32).toString("base64url");
      grants.set(key, { ...grant });
      return key;
    },
    get(key: string): InternalGrant | null {
      return grants.get(key) ?? null;
    },
    revoke(key: string): void {
      grants.delete(key);
    },
    get size() {
      return grants.size;
    },
  };
}

export type InternalGrants = ReturnType<typeof createInternalGrants>;

export type InjectMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * `ctx.inject` de uma ferramenta do catálogo com a identidade do passe: mesma validação, papéis,
 * isolamento e CSRF das rotas do painel (sem `Origin`, corpo JSON).
 */
export function grantInject(app: FastifyInstance, key: string) {
  return async (method: InjectMethod, url: string, body?: unknown) => {
    const res = await app.inject({
      method,
      url,
      headers: {
        [INTERNAL_GRANT_HEADER]: key,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });
    let json: unknown = null;
    if (res.body) {
      try {
        json = JSON.parse(res.body);
      } catch {
        json = null;
      }
    }
    return { status: res.statusCode, json };
  };
}
