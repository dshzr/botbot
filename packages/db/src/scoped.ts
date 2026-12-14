import { and, desc, eq } from "drizzle-orm";
import type { DbExecutor } from "./client.ts";
import { aiModelsCache, aiProviders } from "./schema/ai.ts";
import { attendants, attendantVersions } from "./schema/attendants.ts";
import { agentRuns } from "./schema/runs.ts";
import { workspaces } from "./schema/workspaces.ts";

type Managed = "id" | "workspaceId" | "createdAt" | "updatedAt";

export type NewAttendant = Omit<typeof attendants.$inferInsert, Managed>;
export type AttendantPatch = Partial<Omit<NewAttendant, "currentVersionId">> & {
  currentVersionId?: string | null;
};
export type NewAttendantVersion = Omit<typeof attendantVersions.$inferInsert, Managed>;
export type NewProvider = Omit<typeof aiProviders.$inferInsert, Managed>;
export type ProviderPatch = Partial<NewProvider>;
export type NewRun = Omit<typeof agentRuns.$inferInsert, Managed>;
export type WorkspacePatch = Partial<Pick<typeof workspaces.$inferInsert, "name" | "timezone">>;

/** Remove do patch o que o chamador nunca pode alterar. */
function sanitize<T extends object>(patch: T): T {
  const { id, workspaceId, createdAt, updatedAt, ...rest } = patch as Record<string, unknown>;
  return rest as T;
}

/**
 * Único caminho de acesso às tabelas de domínio: toda consulta leva `workspace_id`.
 * Registro de outro workspace é tratado como inexistente (`null`).
 */
export function scoped(db: DbExecutor, workspaceId: string) {
  const ownsAttendant = async (id: string) => {
    const [row] = await db
      .select({ id: attendants.id })
      .from(attendants)
      .where(and(eq(attendants.id, id), eq(attendants.workspaceId, workspaceId)));
    return row !== undefined;
  };

  const ownsVersionOf = async (versionId: string, attendantId: string) => {
    const [row] = await db
      .select({ id: attendantVersions.id })
      .from(attendantVersions)
      .where(
        and(
          eq(attendantVersions.id, versionId),
          eq(attendantVersions.workspaceId, workspaceId),
          eq(attendantVersions.attendantId, attendantId),
        ),
      );
    return row !== undefined;
  };

  const ownsProvider = async (id: string) => {
    const [row] = await db
      .select({ id: aiProviders.id })
      .from(aiProviders)
      .where(and(eq(aiProviders.id, id), eq(aiProviders.workspaceId, workspaceId)));
    return row !== undefined;
  };

  return {
    workspaceId,

    /** O próprio workspace (só nome e fuso são editáveis). */
    workspace: {
      get: async () => {
        const [row] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
        return row ?? null;
      },
      update: async (patch: WorkspacePatch) => {
        const set: WorkspacePatch = {};
        if (patch.name !== undefined) set.name = patch.name;
        if (patch.timezone !== undefined) set.timezone = patch.timezone;
        const [row] = await db
          .update(workspaces)
          .set({ ...set, updatedAt: new Date() })
          .where(eq(workspaces.id, workspaceId))
          .returning();
        return row ?? null;
      },
    },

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
      /**
       * Como `get`, mas trava a linha (`FOR UPDATE`) até o fim da transação: usar dentro de
       * `db.transaction` para serializar quem cria versões do mesmo atendente.
       */
      getForUpdate: async (id: string) => {
        const [row] = await db
          .select()
          .from(attendants)
          .where(and(eq(attendants.id, id), eq(attendants.workspaceId, workspaceId)))
          .for("update");
        return row ?? null;
      },
      insert: async (input: NewAttendant) => {
        if (input.currentVersionId != null) {
          throw new Error("versão atual não pode ser definida ao criar o atendente");
        }
        const [row] = await db
          .insert(attendants)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao inserir atendente");
        return row;
      },
      update: async (id: string, patch: AttendantPatch) => {
        if (patch.currentVersionId != null && !(await ownsVersionOf(patch.currentVersionId, id))) {
          throw new Error("versão não encontrada para este atendente");
        }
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
      modelsCache: {
        get: async (providerId: string) => {
          const [row] = await db
            .select()
            .from(aiModelsCache)
            .where(
              and(
                eq(aiModelsCache.providerId, providerId),
                eq(aiModelsCache.workspaceId, workspaceId),
              ),
            );
          return row ?? null;
        },
        put: async (providerId: string, models: unknown) => {
          if (!(await ownsProvider(providerId))) {
            throw new Error("provedor não encontrado neste workspace");
          }
          const [row] = await db
            .insert(aiModelsCache)
            .values({ providerId, workspaceId, models })
            .onConflictDoUpdate({
              target: aiModelsCache.providerId,
              set: { models, fetchedAt: new Date() },
            })
            .returning();
          if (!row) throw new Error("falha ao gravar cache de modelos");
          return row;
        },
        /** Apaga o cache do provedor (ex.: mudou `baseUrl` ou chave); de outro workspace → null. */
        remove: async (providerId: string) => {
          const [row] = await db
            .delete(aiModelsCache)
            .where(
              and(
                eq(aiModelsCache.providerId, providerId),
                eq(aiModelsCache.workspaceId, workspaceId),
              ),
            )
            .returning();
          return row ?? null;
        },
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
