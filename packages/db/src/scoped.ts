import { and, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import type { DbExecutor } from "./client.ts";
import { aiModelsCache, aiProviders } from "./schema/ai.ts";
import { attendants, attendantVersions } from "./schema/attendants.ts";
import { faqEntries, faqs, knowledgeChunks, knowledgeSources } from "./schema/knowledge.ts";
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

  return {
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
