import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "./client.ts";
import {
  type AssistantAttachment,
  type AssistantPendingKind,
  type AssistantRole,
  type AssistantStepStatus,
  assistantMessages,
  assistantPending,
  assistantSteps,
  assistantThreads,
} from "./schema/copilot.ts";

export type AssistantThread = typeof assistantThreads.$inferSelect;
export type AssistantMessage = typeof assistantMessages.$inferSelect;
export type AssistantStep = typeof assistantSteps.$inferSelect;
export type AssistantPending = typeof assistantPending.$inferSelect;

const MAX_TITLE = 120;

/** Repositórios do Copiloto, sempre presos ao workspace (usados via `scoped(db, ws).copilot`). */
export function copilotRepos(db: DbExecutor, workspaceId: string) {
  const inWs = <T extends { workspaceId: unknown }>(table: T) =>
    eq((table as unknown as typeof assistantThreads).workspaceId, workspaceId);

  return {
    threads: {
      /** Só as conversas do próprio usuário (igual ao `threadOf` da rota). */
      list: (userId: string) =>
        db
          .select({
            id: assistantThreads.id,
            title: assistantThreads.title,
            updatedAt: assistantThreads.updatedAt,
          })
          .from(assistantThreads)
          .where(and(inWs(assistantThreads), eq(assistantThreads.userId, userId)))
          .orderBy(desc(assistantThreads.updatedAt), desc(assistantThreads.id))
          .limit(200),
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(assistantThreads)
          .where(and(eq(assistantThreads.id, id), inWs(assistantThreads)));
        return row ?? null;
      },
      create: async (input: { userId: string; title: string }) => {
        const [row] = await db
          .insert(assistantThreads)
          .values({ workspaceId, userId: input.userId, title: input.title.slice(0, MAX_TITLE) })
          .returning();
        if (!row) throw new Error("fio não criado");
        return row;
      },
      update: async (
        id: string,
        patch: { title?: string; providerId?: string | null; model?: string | null },
      ) => {
        const set: Partial<typeof assistantThreads.$inferInsert> = { updatedAt: new Date() };
        if (patch.title !== undefined) set.title = patch.title.slice(0, MAX_TITLE);
        if (patch.providerId !== undefined) set.providerId = patch.providerId;
        if (patch.model !== undefined) set.model = patch.model;
        const [row] = await db
          .update(assistantThreads)
          .set(set)
          .where(and(eq(assistantThreads.id, id), inWs(assistantThreads)))
          .returning();
        return row ?? null;
      },
      remove: async (id: string) => {
        const rows = await db
          .delete(assistantThreads)
          .where(and(eq(assistantThreads.id, id), inWs(assistantThreads)))
          .returning({ id: assistantThreads.id });
        return rows.length > 0;
      },
    },

    messages: {
      list: (threadId: string) =>
        db
          .select()
          .from(assistantMessages)
          .where(and(eq(assistantMessages.threadId, threadId), inWs(assistantMessages)))
          .orderBy(asc(assistantMessages.seq)),
      add: async (
        threadId: string,
        input: { role: AssistantRole; text: string; attachments?: AssistantAttachment[] },
      ) => {
        const [row] = await db
          .insert(assistantMessages)
          .values({
            workspaceId,
            threadId,
            role: input.role,
            text: input.text,
            attachments: input.attachments ?? [],
            seq: sql`(select coalesce(max(${assistantMessages.seq}), 0) + 1 from ${assistantMessages} where ${assistantMessages.threadId} = ${threadId})`,
          })
          .returning();
        if (!row) throw new Error("mensagem não criada");
        return row;
      },
      setText: async (id: string, text: string) => {
        await db
          .update(assistantMessages)
          .set({ text })
          .where(and(eq(assistantMessages.id, id), inWs(assistantMessages)));
      },
    },

    steps: {
      listForThread: (threadId: string) =>
        db
          .select()
          .from(assistantSteps)
          .where(and(eq(assistantSteps.threadId, threadId), inWs(assistantSteps)))
          .orderBy(asc(assistantSteps.createdAt), asc(assistantSteps.id)),
      add: async (input: {
        threadId: string;
        messageId: string;
        tool: string;
        title: string;
        status: AssistantStepStatus;
        link?: string | null;
        summary?: string;
      }) => {
        const [row] = await db
          .insert(assistantSteps)
          .values({
            workspaceId,
            threadId: input.threadId,
            messageId: input.messageId,
            tool: input.tool,
            title: input.title,
            status: input.status,
            link: input.link ?? null,
            summary: input.summary ?? "",
          })
          .returning();
        if (!row) throw new Error("passo não criado");
        return row;
      },
      update: async (
        id: string,
        patch: { status: AssistantStepStatus; link?: string | null; summary?: string },
      ) => {
        const [row] = await db
          .update(assistantSteps)
          .set({
            status: patch.status,
            ...(patch.link !== undefined ? { link: patch.link } : {}),
            ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(assistantSteps.id, id), inWs(assistantSteps)))
          .returning();
        return row ?? null;
      },
    },

    pending: {
      listForThread: (threadId: string) =>
        db
          .select()
          .from(assistantPending)
          .where(and(eq(assistantPending.threadId, threadId), inWs(assistantPending)))
          .orderBy(asc(assistantPending.createdAt)),
      open: async (threadId: string) => {
        const [row] = await db
          .select()
          .from(assistantPending)
          .where(
            and(
              eq(assistantPending.threadId, threadId),
              eq(assistantPending.status, "aberta"),
              inWs(assistantPending),
            ),
          )
          .orderBy(desc(assistantPending.createdAt))
          .limit(1);
        return row ?? null;
      },
      add: async (input: {
        threadId: string;
        messageId: string;
        kind: AssistantPendingKind;
        tool?: string | null;
        args?: Record<string, unknown> | null;
        payload: Record<string, unknown>;
      }) => {
        const [row] = await db
          .insert(assistantPending)
          .values({
            workspaceId,
            threadId: input.threadId,
            messageId: input.messageId,
            kind: input.kind,
            tool: input.tool ?? null,
            args: input.args ?? null,
            payload: input.payload,
          })
          .returning();
        if (!row) throw new Error("pendência não criada");
        return row;
      },
      /** Fecha a pendência se ainda estiver aberta (atômico); `null` se já foi fechada. */
      close: async (id: string, status: "resolvida" | "cancelada") => {
        const [row] = await db
          .update(assistantPending)
          .set({ status, resolvedAt: new Date() })
          .where(
            and(
              eq(assistantPending.id, id),
              eq(assistantPending.status, "aberta"),
              inWs(assistantPending),
            ),
          )
          .returning();
        return row ?? null;
      },
      /** Cancela todas as abertas do fio (nova mensagem do dono, Parar). */
      cancelOpen: (threadId: string) =>
        db
          .update(assistantPending)
          .set({ status: "cancelada", resolvedAt: new Date() })
          .where(
            and(
              eq(assistantPending.threadId, threadId),
              eq(assistantPending.status, "aberta"),
              inWs(assistantPending),
            ),
          )
          .returning(),
    },
  };
}
