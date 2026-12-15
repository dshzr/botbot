import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { RequestCtx } from "../../plugins/session.ts";
import type { Identity } from "../bootstrap.ts";
import type { CopilotInjectResult, CopilotToolCtx } from "./types.ts";

/** Cabeçalho da sessão interna (só `app.inject`; redigido nos logs). */
export const INTERNAL_SESSION_HEADER = "x-botbot-internal";

/**
 * Prefixos que as ferramentas nunca chamam: o próprio Copiloto (laço), o MCP e os tokens
 * pessoais (P8-11), login e sessão, login nas assinaturas do dono (Claude/Codex), setup,
 * tempo real, rotas públicas e o harness de teste.
 */
const BLOCKED_PREFIXES = [
  "/api/copilot",
  "/api/mcp",
  "/api/me/tokens",
  "/api/auth",
  "/api/setup",
  "/api/ws",
  "/api/public",
  "/api/subscriptions",
  "/api/test",
];

type Session = { ctx: RequestCtx; identity: Identity };

/**
 * Sessões internas de curta duração, só em memória: o token (32 bytes aleatórios) vale enquanto
 * o turno roda e é revogado no fim. Não existe fora deste processo.
 */
export type InternalSessions = {
  issue(session: Session): string;
  revoke(token: string): void;
  resolve(token: string): Session | null;
  /** Quantas estão abertas (testes: nada fica para trás). */
  size(): number;
};

export function createInternalSessions(): InternalSessions {
  const open = new Map<string, Session>();
  return {
    issue(session) {
      const token = randomBytes(32).toString("base64url");
      open.set(token, session);
      return token;
    },
    revoke: (token) => {
      open.delete(token);
    },
    resolve(token) {
      if (typeof token !== "string" || token.length !== 43) return null;
      // Busca por igualdade em tempo constante (poucas sessões abertas ao mesmo tempo).
      const given = Buffer.from(token);
      for (const [k, v] of open) {
        const key = Buffer.from(k);
        if (key.length === given.length && timingSafeEqual(key, given)) return v;
      }
      return null;
    },
    size: () => open.size,
  };
}

export class BlockedPathError extends Error {
  override name = "BlockedPathError";
}

/** Só caminhos `/api/...` normais, sem `..`, sem `%2e`, fora dos prefixos bloqueados. */
export function checkToolPath(url: string): string {
  if (!url.startsWith("/api/") || url.includes("..") || /%2e|%2f|%5c|\\/i.test(url)) {
    throw new BlockedPathError("caminho não permitido");
  }
  const path = new URL(url, "http://interno").pathname;
  if (path !== url.split("?")[0]) throw new BlockedPathError("caminho não permitido");
  for (const p of BLOCKED_PREFIXES) {
    if (path === p || path.startsWith(`${p}/`)) throw new BlockedPathError("caminho não permitido");
  }
  return url;
}

/**
 * P8-2: as ferramentas chamam as rotas do painel com a sessão do dono, em processo. Usado pelo
 * runtime do Copiloto (T1) e pelo servidor MCP (T2, com `threadId: null`). `close()` revoga a
 * sessão.
 */
export function createOwnerInjector(
  app: FastifyInstance,
  sessions: InternalSessions,
  session: Session,
  threadId: string | null,
): { ctx: CopilotToolCtx; close(): void } {
  const token = sessions.issue(session);
  let closed = false;
  const ctx: CopilotToolCtx = {
    workspaceId: session.ctx.workspaceId,
    threadId,
    async inject(method, url, body): Promise<CopilotInjectResult> {
      if (closed) throw new BlockedPathError("sessão encerrada");
      checkToolPath(url);
      const res = await app.inject({
        method,
        url,
        headers: {
          [INTERNAL_SESSION_HEADER]: token,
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
    },
  };
  return {
    ctx,
    close() {
      closed = true;
      sessions.revoke(token);
    },
  };
}
