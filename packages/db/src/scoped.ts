import { and, desc, eq } from "drizzle-orm";
import type { Db } from "./client.ts";
import { aiProviders } from "./schema/ai.ts";
import { attendants, attendantVersions } from "./schema/attendants.ts";
import { agentRuns } from "./schema/runs.ts";

type Managed = "id" | "workspaceId" | "createdAt" | "updatedAt";

export type NewAttendant = Omit<typeof attendants.$inferInsert, Managed>;
export type AttendantPatch = Partial<Omit<NewAttendant, "currentVersionId">> & {
  currentVersionId?: string | null;
};
export type NewAttendantVersion = Omit<typeof attendantVersions.$inferInsert, Managed>;
export type NewProvider = Omit<typeof aiProviders.$inferInsert, Managed>;
export type ProviderPatch = Partial<NewProvider>;
export type NewRun = Omit<typeof agentRuns.$inferInsert, Managed>;

/** Remove do patch o que o chamador nunca pode alterar. */
function sanitize<T extends object>(patch: T): T {
  const { id, workspaceId, createdAt, updatedAt, ...rest } = patch as Record<string, unknown>;
  return rest as T;
}

/**
 * Único caminho de acesso às tabelas de domínio: toda consulta leva `workspace_id`.
 * Registro de outro workspace é tratado como inexistente (`null`).
 */
export function scoped(db: Db, workspaceId: string) {
  const ownsAttendant = async (id: string) => {
    const [row] = await db
      .select({ id: attendants.id })
      .from(attendants)
      .where(and(eq(attendants.id, id), eq(attendants.workspaceId, workspaceId)));
    return row !== undefined;
  };

  return {
    workspaceId,

    attendants: {
      list: () =>
        db
          .select()
          .from(attendants)
          .where(eq(attendants.workspaceId, workspaceId))
          .orderBy(desc(attendants.createdAt)),
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(attendants)
          .where(and(eq(attendants.id, id), eq(attendants.workspaceId, workspaceId)));
        return row ?? null;
      },
      insert: async (input: NewAttendant) => {
        const [row] = await db
          .insert(attendants)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao inserir atendente");
        return row;
      },
      update: async (id: string, patch: AttendantPatch) => {
        const [row] = await db
          .update(attendants)
          .set({ ...sanitize(patch), updatedAt: new Date() })
          .where(and(eq(attendants.id, id), eq(attendants.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
      remove: async (id: string) => {
        const [row] = await db
          .delete(attendants)
          .where(and(eq(attendants.id, id), eq(attendants.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },

    attendantVersions: {
      listFor: (attendantId: string) =>
        db
          .select()
          .from(attendantVersions)
          .where(
            and(
              eq(attendantVersions.attendantId, attendantId),
              eq(attendantVersions.workspaceId, workspaceId),
            ),
          )
          .orderBy(desc(attendantVersions.number)),
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(attendantVersions)
          .where(and(eq(attendantVersions.id, id), eq(attendantVersions.workspaceId, workspaceId)));
        return row ?? null;
      },
      insert: async (input: NewAttendantVersion) => {
        if (!(await ownsAttendant(input.attendantId))) {
          throw new Error("atendente não encontrado neste workspace");
        }
        const [row] = await db
          .insert(attendantVersions)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao inserir versão do atendente");
        return row;
      },
    },

    providers: {
      list: () =>
        db
          .select()
          .from(aiProviders)
          .where(eq(aiProviders.workspaceId, workspaceId))
          .orderBy(desc(aiProviders.createdAt)),
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(aiProviders)
          .where(and(eq(aiProviders.id, id), eq(aiProviders.workspaceId, workspaceId)));
        return row ?? null;
      },
      insert: async (input: NewProvider) => {
        const [row] = await db
          .insert(aiProviders)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao inserir provedor");
        return row;
      },
      update: async (id: string, patch: ProviderPatch) => {
        const [row] = await db
          .update(aiProviders)
          .set({ ...sanitize(patch), updatedAt: new Date() })
          .where(and(eq(aiProviders.id, id), eq(aiProviders.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
      remove: async (id: string) => {
        const [row] = await db
          .delete(aiProviders)
          .where(and(eq(aiProviders.id, id), eq(aiProviders.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },

    runs: {
      insert: async (input: NewRun) => {
        const [version] = await db
          .select({ attendantId: attendantVersions.attendantId })
          .from(attendantVersions)
          .where(
            and(
              eq(attendantVersions.id, input.attendantVersionId),
              eq(attendantVersions.workspaceId, workspaceId),
            ),
          );
        if (!(await ownsAttendant(input.attendantId))) {
          throw new Error("atendente não encontrado neste workspace");
        }
        if (!version || version.attendantId !== input.attendantId) {
          throw new Error("versão não encontrada para este atendente");
        }
        const [row] = await db
          .insert(agentRuns)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao registrar execução");
        return row;
      },
    },
  };
}

export type Scoped = ReturnType<typeof scoped>;
