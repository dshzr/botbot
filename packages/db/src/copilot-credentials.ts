import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbExecutor } from "./client.ts";
import { copilotCredentials } from "./schema/copilot-credentials.ts";

export type CopilotCredential = typeof copilotCredentials.$inferSelect;

const t = copilotCredentials;

const isUniqueViolation = (err: unknown) => {
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code;
  return code(err) === "23505" || code((err as { cause?: unknown } | null)?.cause) === "23505";
};

/** Credenciais internas do Copiloto dentro do workspace (P8-12); entram em `scoped(db, ws)`. */
export function copilotCredentialRepos(db: DbExecutor, workspaceId: string) {
  const activeActivation = (userId: string) =>
    and(
      eq(t.workspaceId, workspaceId),
      eq(t.userId, userId),
      eq(t.kind, "copilot"),
      isNull(t.revokedAt),
    );

  return {
    copilotCredentials: {
      /** Ativação vigente do usuário, ou `null`. */
      activation: async (userId: string) => {
        const [row] = await db
          .select()
          .from(t)
          .where(activeActivation(userId))
          .orderBy(desc(t.createdAt))
          .limit(1);
        return row ?? null;
      },
      /** Cria a ativação; se já houver uma, devolve a existente (idempotente). */
      activate: async (userId: string, tokenHash: string) => {
        try {
          const [row] = await db
            .insert(t)
            .values({ workspaceId, userId, kind: "copilot", tokenHash })
            .returning();
          if (!row) throw new Error("falha ao gravar credencial");
          return row;
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
          const [row] = await db.select().from(t).where(activeActivation(userId)).limit(1);
          if (!row) throw err;
          return row;
        }
      },
      /** Revoga a ativação e todas as credenciais de turno dela. Devolve quantas revogou. */
      deactivate: async (userId: string) => {
        const now = new Date();
        const rows = await db
          .update(t)
          .set({ revokedAt: now })
          .where(and(eq(t.workspaceId, workspaceId), eq(t.userId, userId), isNull(t.revokedAt)))
          .returning({ id: t.id });
        return rows.length;
      },
      /** Credencial de turno ligada à ativação vigente; sem ativação → `null`. */
      issueTurn: async (userId: string, tokenHash: string, expiresAt: Date) => {
        const [parent] = await db.select().from(t).where(activeActivation(userId)).limit(1);
        if (!parent) return null;
        const [row] = await db
          .insert(t)
          .values({
            workspaceId,
            userId,
            kind: "turno",
            parentId: parent.id,
            tokenHash,
            expiresAt,
          })
          .returning();
        return row ?? null;
      },
      /** Revoga uma credencial de turno (fim do turno). */
      revokeTurn: async (id: string) => {
        const [row] = await db
          .update(t)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(t.id, id),
              eq(t.workspaceId, workspaceId),
              eq(t.kind, "turno"),
              isNull(t.revokedAt),
            ),
          )
          .returning({ id: t.id });
        return row ?? null;
      },
    },
  };
}

/**
 * Única consulta de credencial SEM workspace: acha a de turno pelo hash (o workspace sai dela).
 * Vale só se não está revogada nem vencida e a ativação-mãe segue ativa.
 */
export async function findActiveCopilotCredential(
  db: DbExecutor,
  tokenHash: string,
  now: Date = new Date(),
): Promise<CopilotCredential | null> {
  const parent = alias(t, "parent");
  const [row] = await db
    .select({ credential: t })
    .from(t)
    .innerJoin(parent, eq(parent.id, t.parentId))
    .where(
      and(
        eq(t.tokenHash, tokenHash),
        eq(t.kind, "turno"),
        isNull(t.revokedAt),
        or(isNull(t.expiresAt), gt(t.expiresAt, now)),
        eq(parent.kind, "copilot"),
        isNull(parent.revokedAt),
        eq(parent.workspaceId, t.workspaceId),
        eq(parent.userId, t.userId),
      ),
    )
    .limit(1);
  return row?.credential ?? null;
}

/** Marca o último uso (o chamador ignora falha). */
export async function touchCopilotCredential(db: DbExecutor, id: string): Promise<void> {
  await db.update(t).set({ lastUsedAt: new Date() }).where(eq(t.id, id));
}
