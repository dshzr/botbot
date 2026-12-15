import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { DbExecutor } from "./client.ts";
import { connectorRepos } from "./connectors.ts";
import { copilotRepos } from "./copilot.ts";
import { copilotCredentialRepos } from "./copilot-credentials.ts";
import { aiModelsCache, aiProviders } from "./schema/ai.ts";
import { attendants, attendantVersions } from "./schema/attendants.ts";
import {
  type ConversationState,
  contacts,
  conversations,
  type MessageFrom,
  messages,
  type SendStatus,
} from "./schema/conversations.ts";
import {
  type InboxChannel,
  type InboxConfig,
  type InboxMode,
  type InboxStatus,
  inboxes,
  WHATSAPP_SERVICE_FIELDS,
} from "./schema/inboxes.ts";
import { faqEntries, faqs, knowledgeChunks, knowledgeSources } from "./schema/knowledge.ts";
import { mediaObjects } from "./schema/media.ts";
import { quickReplies } from "./schema/quick-replies.ts";
import { agentRuns } from "./schema/runs.ts";
import { whatsappAuth } from "./schema/whatsapp.ts";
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
export type WorkspacePatch = Partial<
  Pick<
    typeof workspaces.$inferInsert,
    "name" | "timezone" | "embeddingProviderId" | "embeddingModel"
  >
>;

export type NewFaq = Omit<typeof faqs.$inferInsert, Managed>;
export type FaqPatch = Partial<NewFaq>;
export type NewFaqEntry = Omit<typeof faqEntries.$inferInsert, Managed>;
/** `faqId` fica de fora: mover a entrada deixaria os pedaços com o `faq_id` antigo. */
export type FaqEntryPatch = Partial<Omit<NewFaqEntry, "faqId">>;
export type NewKnowledgeSource = Omit<typeof knowledgeSources.$inferInsert, Managed>;
export type KnowledgeSourcePatch = Partial<Omit<NewKnowledgeSource, "faqId">>;
/** Pedaço a gravar: `faqId`, `sourceId`, `entryId` e `ord` vêm do repositório. */
export type NewKnowledgeChunk = Omit<
  typeof knowledgeChunks.$inferInsert,
  Managed | "faqId" | "sourceId" | "entryId" | "ord" | "tsv"
>;

/** `publicKey` é gerada pelo banco; o canal não muda depois de criada. */
export type NewInbox = Omit<typeof inboxes.$inferInsert, Managed | "publicKey">;
export type InboxPatch = Partial<Omit<NewInbox, "channel">>;
export type InboxFilters = {
  /** Nome, sem diferenciar maiúscula. */
  q?: string;
  channel?: InboxChannel;
  mode?: InboxMode;
  /** `atendente`: aponta para um atendente; `humano`: sem atendente. */
  destination?: "atendente" | "humano";
  /** Aba "Em uso" (`ativa`, padrão) ou "Encerradas". */
  status?: InboxStatus;
};

export type ContactData = { name?: string | null; phone?: string | null };
export type ContactPatch = Partial<Pick<typeof contacts.$inferInsert, "name" | "phone" | "notes">>;

export type NewConversation = Pick<
  typeof conversations.$inferInsert,
  "inboxId" | "contactId" | "attendantId" | "state" | "lastMessageFrom" | "lastActivityAt"
> & { handoffReason?: string | null };
export type ConversationPatch = Partial<
  Pick<
    typeof conversations.$inferInsert,
    "attendantId" | "unknownStreak" | "outOfHoursSentAt" | "handoffReason"
  >
>;
/**
 * Filtros da tela de Conversas (ruling R-AA): `abertas` (padrão: `bot` e `humano`), só `bot`, só
 * `humano`, `encerradas` ou `todas`.
 */
export const CONVERSATION_FILTERS = ["abertas", "bot", "humano", "encerradas", "todas"] as const;
export type ConversationFilter = (typeof CONVERSATION_FILTERS)[number];
/** Posição na lista (keyset): `last_activity_at` exato (texto do banco) e o id. */
export type ConversationCursor = { at: string; id: string };
export type ConversationFilters = {
  /** Padrão `abertas`. */
  filter?: ConversationFilter;
  /** Nome ou telefone do contato, ou texto da última mensagem. */
  q?: string;
  inboxId?: string;
  /** Continua depois deste item (ordem: `last_activity_at` desc, id desc). */
  cursor?: ConversationCursor;
  /** Padrão 30, no máximo 200. */
  limit?: number;
};
/** Última mensagem da conversa, para a lista. */
export type LastMessage = { text: string; direction: "in" | "out"; createdAt: Date };

type MessageInsert = typeof messages.$inferInsert;
/** Mensagem recebida do canal: `direction = in`; `author` padrão `contact`. */
export type NewInboundMessage = Omit<
  MessageInsert,
  Managed | "direction" | "author" | "sendStatus" | "sendError" | "agentRunId"
> & { author?: "contact" | "human" | "system" };
/** Mensagem a enviar (bot, humano ou sistema): `direction = out`; `sendStatus` padrão `pendente`. */
export type NewOutboundMessage = Omit<MessageInsert, Managed | "direction" | "author"> & {
  author: "bot" | "human" | "system";
};
export type ListMessagesOptions = {
  /** Id de mensagem: devolve só as anteriores a ela (paginação para trás). */
  before?: string;
  /** No máximo 200. */
  limit: number;
};

export type NewQuickReply = Omit<typeof quickReplies.$inferInsert, Managed>;
export type QuickReplyPatch = Partial<NewQuickReply>;
export type NewMedia = Omit<typeof mediaObjects.$inferInsert, Managed>;

/** Atalho de resposta rápida já usado neste workspace. */
export class DuplicateShortcutError extends Error {
  override name = "DuplicateShortcutError";
  readonly shortcut: string;
  constructor(shortcut: string) {
    super(`o atalho "${shortcut}" já existe neste workspace`);
    this.shortcut = shortcut;
  }
}

/** Violação de índice único (o driver pode vir embrulhado num `DrizzleQueryError`). */
export function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code;
  return code(err) === "23505" || code((err as { cause?: unknown } | null)?.cause) === "23505";
}

/** `%termo%` para `ilike`, com `%`, `_` e `\\` escapados. */
function likePattern(q: string | undefined): string | null {
  const term = q?.trim();
  return term ? `%${term.replace(/[\\%_]/g, "\\$&")}%` : null;
}

const clampLimit = (n: number | undefined, fallback: number) =>
  Math.min(Math.max(Math.trunc(n ?? fallback), 1), 200);

/** Trecho devolvido pela busca híbrida; `score` é a soma do ranking recíproco (k = 60). */
export type SearchHit = {
  chunkId: string;
  faqId: string;
  text: string;
  title: string | null;
  page: number | null;
  /** Título da fonte (arquivo ou página); `null` em entradas manuais (o `title` já é a pergunta). */
  sourceTitle: string | null;
  score: number;
};

export type HybridSearchInput = {
  faqIds: string[];
  embedding: number[];
  embeddingModel: string;
  text: string;
  limit: number;
  /** Só entram no ranking vetorial pedaços com similaridade de cosseno >= isto. */
  minSimilarity?: number;
};

/** Candidatos por lado (vetorial e textual) antes de combinar. */
const SEARCH_CANDIDATES = 20;
const RRF_K = 60;
/**
 * Calibrado com bge-m3 real (Ollama), em trechos de FAQ em português: consultas relacionadas
 * ficaram em 0,60-0,73 (ex.: "aceita pix?" 0,73; "posso devolver o produto?" 0,60) e as sem
 * relação em 0,22-0,50 ("oi" 0,34-0,41; "obrigado" 0,43-0,50). 0,55 separa os dois grupos.
 */
export const DEFAULT_MIN_SIMILARITY = 0.55;

/** A fonte ou entrada não existe mais (apagada enquanto era indexada) neste workspace. */
export class ParentGoneError extends Error {
  override name = "ParentGoneError";
  readonly parent: "source" | "entry";
  readonly id: string;
  constructor(parent: "source" | "entry", id: string) {
    super(`${parent === "source" ? "fonte" : "entrada"} não encontrada neste workspace`);
    this.parent = parent;
    this.id = id;
  }
}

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

  const ownsFaq = async (id: string) => {
    const [row] = await db
      .select({ id: faqs.id })
      .from(faqs)
      .where(and(eq(faqs.id, id), eq(faqs.workspaceId, workspaceId)));
    return row !== undefined;
  };

  const ownedFaqIds = async (ids: string[]) => {
    if (ids.length === 0) return [];
    const rows = await db
      .select({ id: faqs.id })
      .from(faqs)
      .where(and(inArray(faqs.id, ids), eq(faqs.workspaceId, workspaceId)));
    return rows.map((r) => r.id);
  };

  const ownsInbox = async (id: string) => {
    const [row] = await db
      .select({ id: inboxes.id })
      .from(inboxes)
      .where(and(eq(inboxes.id, id), eq(inboxes.workspaceId, workspaceId)));
    return row !== undefined;
  };

  const assertAttendant = async (id: string | null | undefined) => {
    if (id != null && !(await ownsAttendant(id))) {
      throw new Error("atendente não encontrado neste workspace");
    }
  };

  /** A conversa é deste workspace e desta caixa. */
  const assertConversationIn = async (conversationId: string, inboxId: string) => {
    const [row] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          eq(conversations.workspaceId, workspaceId),
          eq(conversations.inboxId, inboxId),
        ),
      );
    if (!row) throw new Error("conversa não encontrada nesta caixa");
  };

  const assertMedia = async (id: string | null | undefined) => {
    if (id == null) return;
    const [row] = await db
      .select({ id: mediaObjects.id })
      .from(mediaObjects)
      .where(and(eq(mediaObjects.id, id), eq(mediaObjects.workspaceId, workspaceId)));
    if (!row) throw new Error("mídia não encontrada neste workspace");
  };

  const assertRun = async (id: string | null | undefined) => {
    if (id == null) return;
    const [row] = await db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(and(eq(agentRuns.id, id), eq(agentRuns.workspaceId, workspaceId)));
    if (!row) throw new Error("execução não encontrada neste workspace");
  };

  const assertConversation = async (id: string | null | undefined) => {
    if (id == null) return;
    const [row] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.workspaceId, workspaceId)));
    if (!row) throw new Error("conversa não encontrada neste workspace");
  };

  const insertQuickReply = async (input: NewQuickReply) => {
    try {
      const [row] = await db
        .insert(quickReplies)
        .values({ ...sanitize(input), workspaceId })
        .returning();
      if (!row) throw new Error("falha ao inserir resposta rápida");
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateShortcutError(input.shortcut);
      throw err;
    }
  };

  return {
    ...connectorRepos(db, workspaceId),
    copilot: copilotRepos(db, workspaceId),
    ...copilotCredentialRepos(db, workspaceId),
    workspaceId,

    /** O próprio workspace (nome, fuso e destino dos embeddings são editáveis). */
    workspace: {
      get: async () => {
        const [row] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
        return row ?? null;
      },
      update: async (patch: WorkspacePatch) => {
        if (patch.embeddingProviderId && !(await ownsProvider(patch.embeddingProviderId))) {
          throw new Error("provedor não encontrado neste workspace");
        }
        const set: WorkspacePatch = {};
        if (patch.name !== undefined) set.name = patch.name;
        if (patch.timezone !== undefined) set.timezone = patch.timezone;
        if (patch.embeddingProviderId !== undefined) {
          set.embeddingProviderId = patch.embeddingProviderId;
        }
        if (patch.embeddingModel !== undefined) set.embeddingModel = patch.embeddingModel;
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

    faqs: {
      /** Lista os FAQs do workspace; `q` filtra pelo nome, sem diferenciar maiúscula. */
      list: (q?: string) => {
        const term = q?.trim();
        const escaped = term?.replace(/[\\%_]/g, "\\$&");
        return db
          .select()
          .from(faqs)
          .where(
            and(
              eq(faqs.workspaceId, workspaceId),
              escaped ? ilike(faqs.name, `%${escaped}%`) : undefined,
            ),
          )
          .orderBy(desc(faqs.createdAt));
      },
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(faqs)
          .where(and(eq(faqs.id, id), eq(faqs.workspaceId, workspaceId)));
        return row ?? null;
      },
      insert: async (input: NewFaq) => {
        const [row] = await db
          .insert(faqs)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao inserir FAQ");
        return row;
      },
      update: async (id: string, patch: FaqPatch) => {
        const [row] = await db
          .update(faqs)
          .set({ ...sanitize(patch), updatedAt: new Date() })
          .where(and(eq(faqs.id, id), eq(faqs.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
      /** Apaga o FAQ e, em cascata, entradas, fontes e pedaços. */
      remove: async (id: string) => {
        const [row] = await db
          .delete(faqs)
          .where(and(eq(faqs.id, id), eq(faqs.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
      /** Dos ids recebidos, devolve só os que são FAQs deste workspace. */
      ownedIds: async (ids: string[]) => {
        if (ids.length === 0) return [];
        const rows = await db
          .select({ id: faqs.id })
          .from(faqs)
          .where(and(inArray(faqs.id, ids), eq(faqs.workspaceId, workspaceId)));
        return rows.map((r) => r.id);
      },
    },

    faqEntries: {
      listFor: (faqId: string) =>
        db
          .select()
          .from(faqEntries)
          .where(and(eq(faqEntries.faqId, faqId), eq(faqEntries.workspaceId, workspaceId)))
          .orderBy(faqEntries.createdAt, faqEntries.id),
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(faqEntries)
          .where(and(eq(faqEntries.id, id), eq(faqEntries.workspaceId, workspaceId)));
        return row ?? null;
      },
      insert: async (input: NewFaqEntry) => {
        if (!(await ownsFaq(input.faqId))) throw new Error("FAQ não encontrado neste workspace");
        const [row] = await db
          .insert(faqEntries)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao inserir entrada do FAQ");
        return row;
      },
      update: async (id: string, patch: FaqEntryPatch) => {
        const [row] = await db
          .update(faqEntries)
          .set({ ...sanitize(patch), faqId: undefined, updatedAt: new Date() })
          .where(and(eq(faqEntries.id, id), eq(faqEntries.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
      remove: async (id: string) => {
        const [row] = await db
          .delete(faqEntries)
          .where(and(eq(faqEntries.id, id), eq(faqEntries.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },

    knowledgeSources: {
      listFor: (faqId: string) =>
        db
          .select()
          .from(knowledgeSources)
          .where(
            and(eq(knowledgeSources.faqId, faqId), eq(knowledgeSources.workspaceId, workspaceId)),
          )
          .orderBy(knowledgeSources.createdAt, knowledgeSources.id),
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(knowledgeSources)
          .where(and(eq(knowledgeSources.id, id), eq(knowledgeSources.workspaceId, workspaceId)));
        return row ?? null;
      },
      insert: async (input: NewKnowledgeSource) => {
        if (!(await ownsFaq(input.faqId))) throw new Error("FAQ não encontrado neste workspace");
        const [row] = await db
          .insert(knowledgeSources)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao inserir fonte");
        return row;
      },
      update: async (id: string, patch: KnowledgeSourcePatch) => {
        const [row] = await db
          .update(knowledgeSources)
          .set({ ...sanitize(patch), faqId: undefined, updatedAt: new Date() })
          .where(and(eq(knowledgeSources.id, id), eq(knowledgeSources.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
      /** Fontes `pronto` -> `na_fila` (a troca de modelo vai reindexá-las); devolve os ids marcados. */
      markReadyAsQueued: async () => {
        const rows = await db
          .update(knowledgeSources)
          .set({ status: "na_fila", error: null, updatedAt: new Date() })
          .where(
            and(
              eq(knowledgeSources.workspaceId, workspaceId),
              eq(knowledgeSources.status, "pronto"),
            ),
          )
          .returning({ id: knowledgeSources.id });
        return rows.map((r) => r.id);
      },
      /** Desfaz `markReadyAsQueued` (só as que continuam `na_fila`). */
      restoreReady: async (ids: string[]) => {
        if (ids.length === 0) return;
        await db
          .update(knowledgeSources)
          .set({ status: "pronto", updatedAt: new Date() })
          .where(
            and(
              eq(knowledgeSources.workspaceId, workspaceId),
              eq(knowledgeSources.status, "na_fila"),
              inArray(knowledgeSources.id, ids),
            ),
          );
      },
      remove: async (id: string) => {
        const [row] = await db
          .delete(knowledgeSources)
          .where(and(eq(knowledgeSources.id, id), eq(knowledgeSources.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },

    knowledgeChunks: {
      /**
       * Troca, numa transação, todos os pedaços da fonte pelos novos (`ord` = posição no array)
       * e atualiza `chunk_count`. Fonte de outro workspace (ou inexistente) lança `ParentGoneError`.
       */
      replaceForSource: (sourceId: string, chunks: NewKnowledgeChunk[]) =>
        db.transaction(async (tx) => {
          const [source] = await tx
            .select({ faqId: knowledgeSources.faqId })
            .from(knowledgeSources)
            .where(
              and(eq(knowledgeSources.id, sourceId), eq(knowledgeSources.workspaceId, workspaceId)),
            )
            .for("update");
          if (!source) throw new ParentGoneError("source", sourceId);
          await tx
            .delete(knowledgeChunks)
            .where(
              and(
                eq(knowledgeChunks.sourceId, sourceId),
                eq(knowledgeChunks.workspaceId, workspaceId),
              ),
            );
          if (chunks.length > 0) {
            await tx.insert(knowledgeChunks).values(
              chunks.map((c, ord) => ({
                ...sanitize(c),
                workspaceId,
                faqId: source.faqId,
                sourceId,
                entryId: null,
                ord,
              })),
            );
          }
          await tx
            .update(knowledgeSources)
            .set({ chunkCount: chunks.length, updatedAt: new Date() })
            .where(eq(knowledgeSources.id, sourceId));
        }),
      /** Troca, numa transação, o pedaço único da entrada (pergunta + variações + resposta). */
      replaceForEntry: (entryId: string, chunk: NewKnowledgeChunk) =>
        db.transaction(async (tx) => {
          const [entry] = await tx
            .select({ faqId: faqEntries.faqId })
            .from(faqEntries)
            .where(and(eq(faqEntries.id, entryId), eq(faqEntries.workspaceId, workspaceId)))
            .for("update");
          if (!entry) throw new ParentGoneError("entry", entryId);
          await tx
            .delete(knowledgeChunks)
            .where(
              and(
                eq(knowledgeChunks.entryId, entryId),
                eq(knowledgeChunks.workspaceId, workspaceId),
              ),
            );
          await tx.insert(knowledgeChunks).values({
            ...sanitize(chunk),
            workspaceId,
            faqId: entry.faqId,
            sourceId: null,
            entryId,
            ord: 0,
          });
        }),
      countFor: async (faqId: string) => {
        const [row] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(knowledgeChunks)
          .where(
            and(eq(knowledgeChunks.faqId, faqId), eq(knowledgeChunks.workspaceId, workspaceId)),
          );
        return row?.n ?? 0;
      },
    },

    knowledge: {
      /**
       * Situação da indexação do workspace: fontes por status e entradas (indexada = tem pedaço
       * com vetor gravado pelo modelo `model`).
       */
      indexStatus: async (model: string) => {
        // Fonte `pronto` com pedaço de outro modelo ainda espera reindexação: conta como `na_fila`.
        const effective = sql<string>`case when ${knowledgeSources.status} = 'pronto' and exists (
          select 1 from ${knowledgeChunks} c
          where c.source_id = knowledge_sources.id
            and c.workspace_id = ${workspaceId}
            and c.embedding_model is distinct from ${model}
        ) then 'na_fila' else ${knowledgeSources.status} end`;
        const sources = await db
          .select({ status: effective, n: sql<number>`count(*)::int` })
          .from(knowledgeSources)
          .where(eq(knowledgeSources.workspaceId, workspaceId))
          .groupBy(sql`1`);
        const [entries] = await db
          .select({
            total: sql<number>`count(*)::int`,
            indexed: sql<number>`(count(*) filter (where exists (
              select 1 from ${knowledgeChunks} c
              where c.entry_id = faq_entries.id
                and c.workspace_id = ${workspaceId}
                and c.embedding is not null
                and c.embedding_model = ${model}
            )))::int`,
            failed: sql<number>`(count(*) filter (where exists (
              select 1 from ${knowledgeChunks} c
              where c.entry_id = faq_entries.id
                and c.workspace_id = ${workspaceId}
                and c.embedding is null
            )))::int`,
          })
          .from(faqEntries)
          .where(eq(faqEntries.workspaceId, workspaceId));
        return {
          sources: Object.fromEntries(sources.map((r) => [r.status, r.n])) as Partial<
            Record<(typeof knowledgeSources.$inferSelect)["status"], number>
          >,
          entries: {
            total: entries?.total ?? 0,
            indexed: entries?.indexed ?? 0,
            failed: entries?.failed ?? 0,
          },
        };
      },
      /**
       * O que ainda precisa de indexação com o modelo `model`: fontes que não estão `pronto`
       * (ou têm pedaço de outro modelo) e entradas sem pedaço com vetor desse modelo.
       */
      pendingItems: async (model: string) => {
        const sources = await db
          .select({ id: knowledgeSources.id })
          .from(knowledgeSources)
          .where(
            and(
              eq(knowledgeSources.workspaceId, workspaceId),
              sql`(${knowledgeSources.status} <> 'pronto' or exists (
                select 1 from ${knowledgeChunks} c
                where c.source_id = knowledge_sources.id
                  and c.workspace_id = ${workspaceId}
                  and c.embedding_model is distinct from ${model}
              ))`,
            ),
          );
        const entries = await db
          .select({ id: faqEntries.id })
          .from(faqEntries)
          .where(
            and(
              eq(faqEntries.workspaceId, workspaceId),
              sql`not exists (
                select 1 from ${knowledgeChunks} c
                where c.entry_id = faq_entries.id
                  and c.workspace_id = ${workspaceId}
                  and c.embedding is not null
                  and c.embedding_model = ${model}
              )`,
            ),
          );
        return { sourceIds: sources.map((r) => r.id), entryIds: entries.map((r) => r.id) };
      },
      /**
       * Busca híbrida: 20 melhores por cosseno (só `embedding_model` igual ao pedido; HNSW) e 20
       * pela busca textual em português, combinados por ranking recíproco. FAQs de outro
       * workspace são descartados por `ownedIds`, e toda consulta leva `workspace_id`.
       * Roda numa transação com `SET LOCAL hnsw.iterative_scan = strict_order` para o filtro não
       * deixar a parte vetorial com menos de 20 linhas quando existem.
       */
      hybridSearch: async (input: HybridSearchInput): Promise<SearchHit[]> => {
        const faqIds = await ownedFaqIds(input.faqIds);
        if (faqIds.length === 0 || input.limit <= 0) return [];
        const ids = sql.join(
          faqIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        );
        const vector = JSON.stringify(input.embedding);
        const rows = await db.transaction(async (tx) => {
          // pgvector >= 0.8: o filtro de workspace/FAQ vem depois do HNSW; sem varredura iterativa
          // a parte vetorial poderia voltar vazia. Versões sem o parâmetro seguem sem ele.
          try {
            await tx.transaction((sp) =>
              sp.execute(sql`set local hnsw.iterative_scan = strict_order`),
            );
          } catch {
            // parâmetro desconhecido (pgvector antigo)
          }
          return tx.execute<{
            chunk_id: string;
            faq_id: string;
            text: string;
            title: string | null;
            page: number | null;
            source_title: string | null;
            score: number;
          }>(sql`
          with vec as (
            select id, row_number() over (order by dist) as pos
            from (
              select id, embedding <=> ${vector}::vector as dist
              from knowledge_chunks
              where workspace_id = ${workspaceId}::uuid
                and faq_id in (${ids})
                and embedding_model = ${input.embeddingModel}
                and embedding is not null
              order by embedding <=> ${vector}::vector
              limit ${SEARCH_CANDIDATES}
            ) nearest
            where dist <= ${1 - (input.minSimilarity ?? DEFAULT_MIN_SIMILARITY)}
          ),
          txt as (
            select id, row_number() over (order by ts_rank_cd(tsv, q) desc, id) as pos
            from knowledge_chunks, websearch_to_tsquery('portuguese', ${input.text}) q
            where workspace_id = ${workspaceId}::uuid
              and faq_id in (${ids})
              and tsv @@ q
            order by ts_rank_cd(tsv, q) desc, id
            limit ${SEARCH_CANDIDATES}
          ),
          fused as (
            select coalesce(vec.id, txt.id) as id,
              coalesce(1.0 / (${RRF_K} + vec.pos), 0) + coalesce(1.0 / (${RRF_K} + txt.pos), 0) as score
            from vec full outer join txt on vec.id = txt.id
          )
          select c.id as chunk_id, c.faq_id, c.text, c.title, c.page,
            s.title as source_title, fused.score::float8 as score
          from fused
          join knowledge_chunks c on c.id = fused.id and c.workspace_id = ${workspaceId}::uuid
          left join knowledge_sources s on s.id = c.source_id
          order by fused.score desc, c.id
          limit ${input.limit}
        `);
        });
        return Array.from(rows, (r) => ({
          chunkId: r.chunk_id,
          faqId: r.faq_id,
          text: r.text,
          title: r.title,
          page: r.page,
          sourceTitle: r.source_title,
          score: Number(r.score),
        }));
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

    inboxes: {
      /** Caixas do workspace (padrão: só `ativa`), mais recentes primeiro. */
      list: (filters: InboxFilters = {}) => {
        const pattern = likePattern(filters.q);
        return db
          .select()
          .from(inboxes)
          .where(
            and(
              eq(inboxes.workspaceId, workspaceId),
              eq(inboxes.status, filters.status ?? "ativa"),
              filters.channel ? eq(inboxes.channel, filters.channel) : undefined,
              filters.mode ? eq(inboxes.mode, filters.mode) : undefined,
              filters.destination === "atendente"
                ? sql`${inboxes.attendantId} is not null`
                : filters.destination === "humano"
                  ? isNull(inboxes.attendantId)
                  : undefined,
              pattern ? ilike(inboxes.name, pattern) : undefined,
            ),
          )
          .orderBy(desc(inboxes.createdAt), desc(inboxes.id));
      },
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(inboxes)
          .where(and(eq(inboxes.id, id), eq(inboxes.workspaceId, workspaceId)));
        return row ?? null;
      },
      insert: async (input: NewInbox) => {
        await assertAttendant(input.attendantId);
        const { publicKey: _k, ...rest } = sanitize(input) as NewInbox & { publicKey?: unknown };
        // Modo humano não tem atendente (R-X).
        if (rest.mode === "humano") rest.attendantId = null;
        const [row] = await db
          .insert(inboxes)
          .values({ ...rest, workspaceId })
          .returning();
        if (!row) throw new Error("falha ao inserir caixa de entrada");
        return row;
      },
      update: async (id: string, patch: InboxPatch) => {
        await assertAttendant(patch.attendantId);
        const {
          publicKey: _k,
          channel: _c,
          ...rest
        } = sanitize(patch) as InboxPatch & {
          publicKey?: unknown;
          channel?: unknown;
        };
        // Modo humano não tem atendente (R-X).
        if (rest.mode === "humano") rest.attendantId = null;
        // O `config` novo substitui o antigo, mas os campos do serviço `whatsapp` (status, número,
        // nome, motivo) continuam os do banco: só `mergeConfig` os escreve.
        let config: SQL | undefined;
        if (rest.config) {
          const incoming = { ...rest.config };
          for (const k of WHATSAPP_SERVICE_FIELDS) delete incoming[k];
          const kept = sql.join(
            WHATSAPP_SERVICE_FIELDS.map((k) => sql`${k}::text, ${inboxes.config}->${k}`),
            sql`, `,
          );
          config = sql`${JSON.stringify(incoming)}::jsonb || jsonb_strip_nulls(jsonb_build_object(${kept}))`;
        }
        const [row] = await db
          .update(inboxes)
          .set({ ...rest, ...(config ? { config } : {}), updatedAt: new Date() })
          .where(and(eq(inboxes.id, id), eq(inboxes.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
      /**
       * Mescla campos no `config` (`config || patch`) sem tocar no resto: é como o serviço
       * `whatsapp` grava status, número, nome e motivo sem atropelar um PATCH ao mesmo tempo.
       */
      mergeConfig: async (id: string, patch: Partial<InboxConfig>) => {
        const [row] = await db
          .update(inboxes)
          .set({
            config: sql`${inboxes.config} || ${JSON.stringify(patch)}::jsonb`,
            updatedAt: new Date(),
          })
          .where(and(eq(inboxes.id, id), eq(inboxes.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },

    /** Caixas apontadas para um atendente (`inboxes.attendant_id`, a fonte da verdade). */
    attendantInboxes: {
      list: (attendantId: string) =>
        db
          .select()
          .from(inboxes)
          .where(and(eq(inboxes.workspaceId, workspaceId), eq(inboxes.attendantId, attendantId)))
          .orderBy(desc(inboxes.createdAt), desc(inboxes.id)),
      /**
       * Lista exata: as caixas de `inboxIds` passam a apontar para o atendente (mesmo que antes
       * apontassem para outro) e as que apontavam para ele e ficaram de fora ficam sem atendente.
       * Quem chama confere as caixas e roda numa transação.
       */
      set: async (attendantId: string, inboxIds: string[]) => {
        await assertAttendant(attendantId);
        const now = new Date();
        await db
          .update(inboxes)
          .set({ attendantId: null, updatedAt: now })
          .where(
            and(
              eq(inboxes.workspaceId, workspaceId),
              eq(inboxes.attendantId, attendantId),
              inboxIds.length > 0 ? notInArray(inboxes.id, inboxIds) : undefined,
            ),
          );
        if (inboxIds.length === 0) return;
        await db
          .update(inboxes)
          .set({ attendantId, updatedAt: now })
          .where(and(eq(inboxes.workspaceId, workspaceId), inArray(inboxes.id, inboxIds)));
      },
    },

    contacts: {
      /**
       * Contato da caixa pelo id externo do canal: cria na primeira vez; depois atualiza
       * `last_seen_at` e só os dados que vieram (nome ou telefone ausente mantém o anterior).
       */
      upsertByExternalId: async (inboxId: string, externalId: string, data: ContactData = {}) => {
        if (!(await ownsInbox(inboxId))) throw new Error("caixa não encontrada neste workspace");
        const now = new Date();
        const [row] = await db
          .insert(contacts)
          .values({
            workspaceId,
            inboxId,
            externalId,
            name: data.name ?? null,
            phone: data.phone ?? null,
            firstSeenAt: now,
            lastSeenAt: now,
          })
          .onConflictDoUpdate({
            target: [contacts.inboxId, contacts.externalId],
            set: {
              name: sql`coalesce(excluded.name, ${contacts.name})`,
              phone: sql`coalesce(excluded.phone, ${contacts.phone})`,
              lastSeenAt: now,
              updatedAt: now,
            },
          })
          .returning();
        if (!row) throw new Error("falha ao gravar contato");
        return row;
      },
      /**
       * Troca o id externo do contato (WhatsApp: o LID ganhou número). Se já existe contato com o
       * id novo, nada muda e volta esse contato; senão o do id antigo é atualizado no lugar (a
       * conversa e o histórico seguem com ele). `null` se não há nenhum dos dois.
       */
      rekey: async (
        inboxId: string,
        fromExternalId: string,
        toExternalId: string,
        data: { phone?: string | null } = {},
      ) => {
        const scope = (externalId: string) =>
          and(
            eq(contacts.inboxId, inboxId),
            eq(contacts.externalId, externalId),
            eq(contacts.workspaceId, workspaceId),
          );
        const [existing] = await db.select().from(contacts).where(scope(toExternalId));
        if (existing) return existing;
        try {
          const [row] = await db
            .update(contacts)
            .set({
              externalId: toExternalId,
              ...(data.phone !== undefined ? { phone: data.phone } : {}),
              updatedAt: new Date(),
            })
            .where(scope(fromExternalId))
            .returning();
          return row ?? null;
        } catch (err) {
          // Corrida: outra mensagem criou o contato do número no meio.
          if (!isUniqueViolation(err)) throw err;
          const [row] = await db.select().from(contacts).where(scope(toExternalId));
          return row ?? null;
        }
      },
      /** Contato da caixa pelo id externo, sem criar (rotas públicas de leitura). */
      findByExternalId: async (inboxId: string, externalId: string) => {
        const [row] = await db
          .select()
          .from(contacts)
          .where(
            and(
              eq(contacts.inboxId, inboxId),
              eq(contacts.externalId, externalId),
              eq(contacts.workspaceId, workspaceId),
            ),
          );
        return row ?? null;
      },
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(contacts)
          .where(and(eq(contacts.id, id), eq(contacts.workspaceId, workspaceId)));
        return row ?? null;
      },
      update: async (id: string, patch: ContactPatch) => {
        const set: ContactPatch = {};
        if (patch.name !== undefined) set.name = patch.name;
        if (patch.phone !== undefined) set.phone = patch.phone;
        if (patch.notes !== undefined) set.notes = patch.notes;
        const [row] = await db
          .update(contacts)
          .set({ ...set, updatedAt: new Date() })
          .where(and(eq(contacts.id, id), eq(contacts.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },

    conversations: {
      /**
       * Lista da tela de Conversas, com contato, caixa e última mensagem, por última atividade
       * (keyset: `cursor` continua depois do item). `q` busca no nome e no telefone do contato e
       * no texto da última mensagem, com `%`, `_` e `\\` escapados.
       */
      list: async (filters: ConversationFilters = {}) => {
        const byFilter: Record<ConversationFilter, SQL | undefined> = {
          abertas: ne(conversations.state, "encerrada"),
          bot: eq(conversations.state, "bot"),
          humano: eq(conversations.state, "humano"),
          encerradas: eq(conversations.state, "encerrada"),
          todas: undefined,
        };
        const lastOf = (column: SQL) => sql`(
          select ${column} from ${messages} m
          where m.conversation_id = ${conversations.id} and m.workspace_id = ${workspaceId}
          order by m.created_at desc, m.id desc
          limit 1
        )`;
        const pattern = likePattern(filters.q);
        const { cursor } = filters;
        const rows = await db
          .select({
            conversation: conversations,
            contact: {
              id: contacts.id,
              externalId: contacts.externalId,
              name: contacts.name,
              phone: contacts.phone,
            },
            inbox: { id: inboxes.id, name: inboxes.name, channel: inboxes.channel },
            lastMessage: sql<{
              text: string;
              direction: "in" | "out";
              createdAt: string;
            } | null>`${lastOf(
              sql`json_build_object('text', m.text, 'direction', m.direction, 'createdAt', m.created_at)`,
            )}`,
            cursorAt: sql<string>`${conversations.lastActivityAt}::text`,
          })
          .from(conversations)
          .innerJoin(
            contacts,
            and(eq(contacts.id, conversations.contactId), eq(contacts.workspaceId, workspaceId)),
          )
          .innerJoin(
            inboxes,
            and(eq(inboxes.id, conversations.inboxId), eq(inboxes.workspaceId, workspaceId)),
          )
          .where(
            and(
              eq(conversations.workspaceId, workspaceId),
              byFilter[filters.filter ?? "abertas"],
              filters.inboxId ? eq(conversations.inboxId, filters.inboxId) : undefined,
              pattern
                ? or(
                    ilike(contacts.name, pattern),
                    ilike(contacts.phone, pattern),
                    sql`${lastOf(sql`m.text`)} ilike ${pattern}`,
                  )
                : undefined,
              cursor
                ? sql`(${conversations.lastActivityAt}, ${conversations.id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`
                : undefined,
            ),
          )
          .orderBy(desc(conversations.lastActivityAt), desc(conversations.id))
          .limit(clampLimit(filters.limit, 30));
        return rows.map((r) => ({
          ...r.conversation,
          contact: r.contact,
          inbox: r.inbox,
          lastMessage: r.lastMessage
            ? {
                text: r.lastMessage.text,
                direction: r.lastMessage.direction,
                createdAt: new Date(r.lastMessage.createdAt),
              }
            : null,
          cursor: { at: r.cursorAt, id: r.conversation.id } satisfies ConversationCursor,
        }));
      },
      /** Ids das conversas abertas da caixa (encerrar a caixa encerra todas). */
      openIdsFor: async (inboxId: string) => {
        const rows = await db
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.workspaceId, workspaceId),
              eq(conversations.inboxId, inboxId),
              ne(conversations.state, "encerrada"),
            ),
          );
        return rows.map((r) => r.id);
      },
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(conversations)
          .where(and(eq(conversations.id, id), eq(conversations.workspaceId, workspaceId)));
        return row ?? null;
      },
      /** Conversa aberta (`bot` ou `humano`) do contato; encerradas não contam. */
      openFor: async (contactId: string) => {
        const [row] = await db
          .select()
          .from(conversations)
          .where(
            and(
              eq(conversations.contactId, contactId),
              eq(conversations.workspaceId, workspaceId),
              ne(conversations.state, "encerrada"),
            ),
          )
          .orderBy(desc(conversations.createdAt))
          .limit(1);
        return row ?? null;
      },
      /**
       * Abre conversa para o contato da caixa. Já existe uma aberta → erro de índice único
       * (`conversations_open_per_contact_unique`): quem chama usa `openFor` antes.
       */
      insert: async (input: NewConversation) => {
        const [contact] = await db
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.id, input.contactId),
              eq(contacts.workspaceId, workspaceId),
              eq(contacts.inboxId, input.inboxId),
            ),
          );
        if (!contact) throw new Error("contato não encontrado nesta caixa");
        await assertAttendant(input.attendantId);
        const [row] = await db
          .insert(conversations)
          .values({
            inboxId: input.inboxId,
            contactId: input.contactId,
            attendantId: input.attendantId ?? null,
            state: input.state,
            lastMessageFrom: input.lastMessageFrom,
            handoffReason: input.handoffReason ?? null,
            lastActivityAt: input.lastActivityAt,
            workspaceId,
          })
          .returning();
        if (!row) throw new Error("falha ao abrir conversa");
        return row;
      },
      /**
       * Muda o estado. `encerrada` grava `closed_at`; voltar a `bot`/`humano` limpa. `handoffReason`
       * só muda quando vem em `opts`.
       */
      setState: async (
        id: string,
        state: ConversationState,
        opts: { handoffReason?: string | null; ifState?: ConversationState } = {},
      ) => {
        const now = new Date();
        const [row] = await db
          .update(conversations)
          .set({
            state,
            closedAt: state === "encerrada" ? now : null,
            ...(opts.handoffReason !== undefined ? { handoffReason: opts.handoffReason } : {}),
            updatedAt: now,
          })
          .where(
            and(
              eq(conversations.id, id),
              eq(conversations.workspaceId, workspaceId),
              // `ifState`: só muda se ainda estiver nesse estado (null = mudou antes).
              opts.ifState ? eq(conversations.state, opts.ifState) : undefined,
            ),
          )
          .returning();
        return row ?? null;
      },
      /** Última conversa encerrada do contato (fora `excludeId`), para o resumo da anterior. */
      previousFor: async (contactId: string, excludeId?: string) => {
        const [row] = await db
          .select()
          .from(conversations)
          .where(
            and(
              eq(conversations.contactId, contactId),
              eq(conversations.workspaceId, workspaceId),
              eq(conversations.state, "encerrada"),
              excludeId ? ne(conversations.id, excludeId) : undefined,
            ),
          )
          .orderBy(desc(conversations.createdAt), desc(conversations.id))
          .limit(1);
        return row ?? null;
      },
      /**
       * Reserva o aviso de fora do horário: grava `out_of_hours_sent_at = at` só se nunca foi
       * enviado ou se o último tem mais de `minGapMs`. Atômico: dois jobs ao mesmo tempo não
       * mandam dois avisos. `true` = quem chamou deve enviar.
       */
      claimOutOfHours: async (id: string, at: Date, minGapMs: number) => {
        const limit = new Date(at.getTime() - minGapMs);
        const rows = await db
          .update(conversations)
          .set({ outOfHoursSentAt: at, updatedAt: new Date() })
          .where(
            and(
              eq(conversations.id, id),
              eq(conversations.workspaceId, workspaceId),
              or(isNull(conversations.outOfHoursSentAt), lt(conversations.outOfHoursSentAt, limit)),
            ),
          )
          .returning({ id: conversations.id });
        return rows.length > 0;
      },
      /** Nova atividade: quem falou por último e quando. */
      touch: async (id: string, from: MessageFrom, at: Date = new Date()) => {
        const [row] = await db
          .update(conversations)
          .set({ lastMessageFrom: from, lastActivityAt: at, updatedAt: new Date() })
          .where(and(eq(conversations.id, id), eq(conversations.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
      /** Campos auxiliares do atendimento (sequência de "não sei", aviso de fora do horário…). */
      update: async (id: string, patch: ConversationPatch) => {
        await assertAttendant(patch.attendantId);
        const set: ConversationPatch = {};
        if (patch.attendantId !== undefined) set.attendantId = patch.attendantId;
        if (patch.unknownStreak !== undefined) set.unknownStreak = patch.unknownStreak;
        if (patch.outOfHoursSentAt !== undefined) set.outOfHoursSentAt = patch.outOfHoursSentAt;
        if (patch.handoffReason !== undefined) set.handoffReason = patch.handoffReason;
        const [row] = await db
          .update(conversations)
          .set({ ...set, updatedAt: new Date() })
          .where(and(eq(conversations.id, id), eq(conversations.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },

    messages: {
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(messages)
          .where(and(eq(messages.id, id), eq(messages.workspaceId, workspaceId)));
        return row ?? null;
      },
      /** Mensagem da caixa pelo id externo do canal (detecta reenvio antes de abrir conversa). */
      findByExternalId: async (inboxId: string, externalId: string) => {
        const [row] = await db
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.inboxId, inboxId),
              eq(messages.externalId, externalId),
              eq(messages.workspaceId, workspaceId),
            ),
          );
        return row ?? null;
      },
      /**
       * Respostas do bot já enviadas ao contato (em qualquer conversa dele) desde `since`: base do
       * limite `maxMessagesPerContactPerHour`. `excludeId` tira a própria mensagem da conta.
       */
      countBotRepliesSince: async (
        contactId: string,
        since: Date,
        opts: { excludeId?: string } = {},
      ) => {
        const [row] = await db
          .select({ n: count() })
          .from(messages)
          .innerJoin(
            conversations,
            and(
              eq(conversations.id, messages.conversationId),
              eq(conversations.workspaceId, workspaceId),
            ),
          )
          .where(
            and(
              eq(messages.workspaceId, workspaceId),
              eq(conversations.contactId, contactId),
              eq(messages.direction, "out"),
              eq(messages.author, "bot"),
              eq(messages.sendStatus, "enviada"),
              gte(messages.createdAt, since),
              opts.excludeId ? ne(messages.id, opts.excludeId) : undefined,
            ),
          );
        return row?.n ?? 0;
      },
      /** Mensagens do contato depois de `afterId` (ids v7 são ordenados pelo tempo). */
      hasInboundAfter: async (conversationId: string, afterId: string) => {
        const [row] = await db
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.conversationId, conversationId),
              eq(messages.workspaceId, workspaceId),
              eq(messages.direction, "in"),
              gt(messages.id, afterId),
            ),
          )
          .limit(1);
        return row !== undefined;
      },
      /**
       * Mensagem de saída mais antiga que `beforeId` ainda por sair na conversa (`pendente` ou
       * `aguardando_limite`), criada a partir de `since`. O job `outbound` espera por ela para
       * manter a ordem de criação; `since` limita quanto uma mensagem perdida pode segurar a fila.
       */
      olderSendable: async (conversationId: string, beforeId: string, since: Date) => {
        const [row] = await db
          .select({ id: messages.id, sendStatus: messages.sendStatus })
          .from(messages)
          .where(
            and(
              eq(messages.conversationId, conversationId),
              eq(messages.workspaceId, workspaceId),
              eq(messages.direction, "out"),
              inArray(messages.sendStatus, ["pendente", "aguardando_limite"]),
              lt(messages.id, beforeId),
              gte(messages.createdAt, since),
            ),
          )
          .orderBy(asc(messages.id))
          .limit(1);
        return row ?? null;
      },
      /**
       * Grava a mensagem recebida do canal. Duplicata `(inbox_id, external_id)` → `null`, sem erro
       * (o canal pode reenviar a mesma mensagem).
       */
      insertInbound: async (input: NewInboundMessage) => {
        await assertConversationIn(input.conversationId, input.inboxId);
        await assertMedia(input.mediaId);
        const [row] = await db
          .insert(messages)
          .values({
            ...sanitize(input),
            author: input.author ?? "contact",
            direction: "in",
            sendStatus: null,
            sendError: null,
            agentRunId: null,
            workspaceId,
          })
          .onConflictDoNothing({
            target: [messages.inboxId, messages.externalId],
            where: sql`${messages.externalId} is not null`,
          })
          .returning();
        return row ?? null;
      },
      /** Grava a mensagem a enviar (bot, humano ou sistema), `pendente` até o canal confirmar. */
      insertOutbound: async (input: NewOutboundMessage) => {
        await assertConversationIn(input.conversationId, input.inboxId);
        await assertMedia(input.mediaId);
        await assertRun(input.agentRunId);
        const [row] = await db
          .insert(messages)
          .values({
            ...sanitize(input),
            direction: "out",
            sendStatus: input.sendStatus === undefined ? "pendente" : input.sendStatus,
            workspaceId,
          })
          .returning();
        if (!row) throw new Error("falha ao gravar mensagem");
        return row;
      },
      /** Últimas `limit` mensagens (antes de `before`, se vier), em ordem cronológica. */
      listFor: async (conversationId: string, opts: ListMessagesOptions) => {
        const rows = await db
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.conversationId, conversationId),
              eq(messages.workspaceId, workspaceId),
              opts.before ? lt(messages.id, opts.before) : undefined,
            ),
          )
          .orderBy(desc(messages.id))
          .limit(clampLimit(opts.limit, 50));
        return rows.reverse();
      },
      /**
       * O que o visitante pode ver, em todas as conversas do contato: as mensagens dele e as
       * saídas já `enviada`s (pendentes, com erro e canceladas nunca). Com `after`, as criadas
       * depois dele (no máximo `limit`, das mais antigas); sem, as últimas `limit`. Sempre em
       * ordem cronológica.
       */
      listVisibleToContact: async (contactId: string, opts: { after?: Date; limit: number }) => {
        const limit = clampLimit(opts.limit, 100);
        const where = and(
          eq(messages.workspaceId, workspaceId),
          eq(conversations.contactId, contactId),
          or(
            eq(messages.direction, "in"),
            and(eq(messages.direction, "out"), eq(messages.sendStatus, "enviada")),
          ),
          // O cliente só conhece o milissegundo (ISO); o banco guarda microssegundos.
          opts.after
            ? sql`date_trunc('milliseconds', ${messages.createdAt}) > ${opts.after.toISOString()}::timestamptz`
            : undefined,
        );
        const query = db
          .select({ message: messages })
          .from(messages)
          .innerJoin(
            conversations,
            and(
              eq(conversations.id, messages.conversationId),
              eq(conversations.workspaceId, workspaceId),
            ),
          )
          .where(where);
        if (opts.after) {
          const rows = await query.orderBy(asc(messages.createdAt), asc(messages.id)).limit(limit);
          return rows.map((r) => r.message);
        }
        const rows = await query.orderBy(desc(messages.createdAt), desc(messages.id)).limit(limit);
        return rows.map((r) => r.message).reverse();
      },
      /** Resultado do envio; `erro` guarda a mensagem de erro, os outros a limpam. */
      setSendStatus: async (
        id: string,
        status: SendStatus,
        opts: { error?: string | null; externalId?: string | null; ifStatus?: SendStatus } = {},
      ) => {
        const [row] = await db
          .update(messages)
          .set({
            sendStatus: status,
            sendError: status === "erro" || status === "cancelada" ? (opts.error ?? null) : null,
            ...(opts.externalId !== undefined ? { externalId: opts.externalId } : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(messages.id, id),
              eq(messages.workspaceId, workspaceId),
              // `ifStatus`: só muda se ainda estiver nesse status (null = mudou antes).
              opts.ifStatus ? eq(messages.sendStatus, opts.ifStatus) : undefined,
            ),
          )
          .returning();
        return row ?? null;
      },
      /**
       * Grava o id do canal numa mensagem já criada, sem mudar o status. O envio do WhatsApp
       * (Task 3 do Plano 5) chama isto **antes** de mandar: o eco `fromMe` que volta do celular
       * encontra o id por `findByExternalId` e não vira resposta humana. Devolve `null` se a
       * mensagem não é deste workspace ou se o id já está em outra mensagem da caixa. Com `text`,
       * troca também o texto (resposta dividida em partes: a mensagem fica com a primeira).
       */
      setExternalId: async (id: string, externalId: string, opts: { text?: string } = {}) => {
        try {
          const [row] = await db
            .update(messages)
            .set({
              externalId,
              ...(opts.text !== undefined ? { text: opts.text } : {}),
              updatedAt: new Date(),
            })
            .where(and(eq(messages.id, id), eq(messages.workspaceId, workspaceId)))
            .returning();
          return row ?? null;
        } catch (err) {
          if (isUniqueViolation(err)) return null;
          throw err;
        }
      },
      /**
       * A mídia está numa mensagem que o visitante pode ver (dele, ou saída já `enviada`) em
       * alguma conversa do contato (R-AD).
       */
      mediaVisibleToContact: async (contactId: string, mediaId: string) => {
        const [row] = await db
          .select({ id: messages.id })
          .from(messages)
          .innerJoin(
            conversations,
            and(
              eq(conversations.id, messages.conversationId),
              eq(conversations.workspaceId, workspaceId),
            ),
          )
          .where(
            and(
              eq(messages.workspaceId, workspaceId),
              eq(messages.mediaId, mediaId),
              eq(conversations.contactId, contactId),
              or(
                eq(messages.direction, "in"),
                and(eq(messages.direction, "out"), eq(messages.sendStatus, "enviada")),
              ),
            ),
          )
          .limit(1);
        return row !== undefined;
      },
    },

    quickReplies: {
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(quickReplies)
          .where(and(eq(quickReplies.id, id), eq(quickReplies.workspaceId, workspaceId)));
        return row ?? null;
      },
      list: () =>
        db
          .select()
          .from(quickReplies)
          .where(eq(quickReplies.workspaceId, workspaceId))
          .orderBy(asc(quickReplies.shortcut), asc(quickReplies.id)),
      /** Atalho repetido no workspace → `DuplicateShortcutError`. */
      insert: insertQuickReply,
      update: async (id: string, patch: QuickReplyPatch) => {
        try {
          const [row] = await db
            .update(quickReplies)
            .set({ ...sanitize(patch), updatedAt: new Date() })
            .where(and(eq(quickReplies.id, id), eq(quickReplies.workspaceId, workspaceId)))
            .returning();
          return row ?? null;
        } catch (err) {
          if (isUniqueViolation(err)) throw new DuplicateShortcutError(patch.shortcut ?? "");
          throw err;
        }
      },
      remove: async (id: string) => {
        const [row] = await db
          .delete(quickReplies)
          .where(and(eq(quickReplies.id, id), eq(quickReplies.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },

    media: {
      insert: async (input: NewMedia) => {
        const [row] = await db
          .insert(mediaObjects)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao gravar mídia");
        return row;
      },
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(mediaObjects)
          .where(and(eq(mediaObjects.id, id), eq(mediaObjects.workspaceId, workspaceId)));
        return row ?? null;
      },
    },

    /**
     * Estado de autenticação do Baileys (`whatsapp_auth`). Os valores chegam e saem cifrados: quem
     * cifra é o serviço `whatsapp` (`usePostgresAuthState`). Caixa de outro workspace = vazio.
     */
    whatsappAuth: {
      get: async (inboxId: string, keys: string[]) => {
        if (keys.length === 0) return [];
        return db
          .select({ key: whatsappAuth.key, valueEncrypted: whatsappAuth.valueEncrypted })
          .from(whatsappAuth)
          .where(
            and(
              eq(whatsappAuth.workspaceId, workspaceId),
              eq(whatsappAuth.inboxId, inboxId),
              inArray(whatsappAuth.key, keys),
            ),
          );
      },
      /** Grava (ou troca) várias chaves de uma vez; a caixa precisa ser deste workspace. */
      upsert: async (inboxId: string, entries: { key: string; valueEncrypted: string }[]) => {
        if (entries.length === 0) return;
        const [inbox] = await db
          .select({ id: inboxes.id })
          .from(inboxes)
          .where(and(eq(inboxes.id, inboxId), eq(inboxes.workspaceId, workspaceId)));
        if (!inbox) throw new Error("caixa não encontrada neste workspace");
        await db
          .insert(whatsappAuth)
          .values(entries.map((e) => ({ ...e, inboxId, workspaceId })))
          .onConflictDoUpdate({
            target: [whatsappAuth.inboxId, whatsappAuth.key],
            set: { valueEncrypted: sql`excluded.value_encrypted`, updatedAt: new Date() },
          });
      },
      remove: async (inboxId: string, keys: string[]) => {
        if (keys.length === 0) return;
        await db
          .delete(whatsappAuth)
          .where(
            and(
              eq(whatsappAuth.workspaceId, workspaceId),
              eq(whatsappAuth.inboxId, inboxId),
              inArray(whatsappAuth.key, keys),
            ),
          );
      },
      /** Chaves de um prefixo (ex.: `lid-mapping:`), para listar um tipo inteiro. */
      listKeys: async (inboxId: string, prefix: string) => {
        const rows = await db
          .select({ key: whatsappAuth.key })
          .from(whatsappAuth)
          .where(
            and(
              eq(whatsappAuth.workspaceId, workspaceId),
              eq(whatsappAuth.inboxId, inboxId),
              sql`starts_with(${whatsappAuth.key}, ${prefix})`,
            ),
          );
        return rows.map((r) => r.key);
      },
      /** Apaga a sessão inteira da caixa (logout). Devolve quantas linhas saíram. */
      clear: async (inboxId: string) => {
        const rows = await db
          .delete(whatsappAuth)
          .where(and(eq(whatsappAuth.workspaceId, workspaceId), eq(whatsappAuth.inboxId, inboxId)))
          .returning({ id: whatsappAuth.id });
        return rows.length;
      },
      count: async (inboxId: string) => {
        const [row] = await db
          .select({ n: count() })
          .from(whatsappAuth)
          .where(and(eq(whatsappAuth.workspaceId, workspaceId), eq(whatsappAuth.inboxId, inboxId)));
        return row?.n ?? 0;
      },
    },

    runs: {
      get: async (id: string) => {
        const [row] = await db
          .select()
          .from(agentRuns)
          .where(and(eq(agentRuns.id, id), eq(agentRuns.workspaceId, workspaceId)));
        return row ?? null;
      },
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
        await assertConversation(input.conversationId);
        const [row] = await db
          .insert(agentRuns)
          .values({ ...sanitize(input), workspaceId })
          .returning();
        if (!row) throw new Error("falha ao registrar execução");
        return row;
      },
      /** Resposta do turno barrada depois (na hora de enviar): a execução guarda o motivo. */
      setSkippedReason: async (id: string, reason: string) => {
        const [row] = await db
          .update(agentRuns)
          .set({ skippedReason: reason, updatedAt: new Date() })
          .where(and(eq(agentRuns.id, id), eq(agentRuns.workspaceId, workspaceId)))
          .returning();
        return row ?? null;
      },
    },
  };
}

export type Scoped = ReturnType<typeof scoped>;
