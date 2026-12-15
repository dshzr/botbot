import { createHash, randomBytes } from "node:crypto";
import {
  type CopilotCredential,
  type Db,
  findActiveCopilotCredential,
  scoped,
  touchCopilotCredential,
} from "@botbot/db";
import type { CopilotAccess } from "./copilot/access.ts";

/** Prefixo das credenciais de turno: facilita achar (e varrer) o valor em textos e logs. */
export const COPILOT_TOKEN_PREFIX = "bb_cop_";
/** Turno dura no máximo 10 min (P8-9); a credencial vence um pouco depois, por folga. */
export const TURN_CREDENTIAL_TTL_MS = 15 * 60_000;

/** sha256 em hex: só isso fica no banco. */
export const hashCredential = (value: string) => createHash("sha256").update(value).digest("hex");

const newSecret = () => `${COPILOT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

export type CopilotIdentity = { credentialId: string; userId: string; workspaceId: string };

/**
 * Credencial interna do Copiloto (P8-12). Uso do runtime (T1):
 *
 * - `enable(userId)` na ativação pelo dono; `disable(userId)` revoga tudo na hora;
 *   `status(userId)` → `{ enabled, enabledAt }`.
 * - Em cada turno com provedor que fala MCP: `issueTurn(userId)` → `{ id, token, expiresAt }`
 *   (o `token` vai para o provedor por env ou arquivo 600, nunca argv/prompt/log/WS) e, no fim,
 *   `revokeTurn(id)`. Sem ativação → `null`.
 */
export function copilotCredentials(db: Db, workspaceId: string) {
  const repo = () => scoped(db, workspaceId).copilotCredentials;
  return {
    async enable(userId: string) {
      // O valor da ativação é descartado: ela só autoriza emitir credenciais de turno.
      const row = await repo().activate(userId, hashCredential(newSecret()));
      return { enabled: true as const, enabledAt: row.createdAt };
    },
    async disable(userId: string) {
      await repo().deactivate(userId);
      return { enabled: false as const };
    },
    async status(userId: string) {
      const row = await repo().activation(userId);
      return { enabled: row !== null, enabledAt: row?.createdAt ?? null };
    },
    async issueTurn(userId: string, ttlMs: number = TURN_CREDENTIAL_TTL_MS) {
      const token = newSecret();
      const expiresAt = new Date(Date.now() + ttlMs);
      const row = await repo().issueTurn(userId, hashCredential(token), expiresAt);
      return row ? { id: row.id, token, expiresAt } : null;
    },
    async revokeTurn(id: string) {
      return (await repo().revokeTurn(id)) !== null;
    },
  };
}

/** Adaptador do contrato `CopilotAccess` (T1) para a ativação no banco (T2). */
export function dbCopilotAccess(db: Db): CopilotAccess {
  return {
    status: (w, u) => copilotCredentials(db, w).status(u),
    enable: (w, u) => copilotCredentials(db, w).enable(u),
    disable: async (w, u) => {
      await copilotCredentials(db, w).disable(u);
    },
  };
}

/** Confere o `Bearer` do `/api/mcp`. Inválida, revogada, vencida ou ativação desligada → `null`. */
export async function verifyCopilotCredential(
  db: Db,
  token: string,
): Promise<CopilotIdentity | null> {
  if (!token.startsWith(COPILOT_TOKEN_PREFIX) || token.length > 200) return null;
  const row: CopilotCredential | null = await findActiveCopilotCredential(
    db,
    hashCredential(token),
  );
  if (!row) return null;
  await touchCopilotCredential(db, row.id).catch(() => {});
  return { credentialId: row.id, userId: row.userId, workspaceId: row.workspaceId };
}
