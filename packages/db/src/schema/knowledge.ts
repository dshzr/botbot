import { sql } from "drizzle-orm";
import {
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { workspaces } from "./workspaces.ts";

/** Dimensão fixa dos embeddings (um índice HNSW exige dimensão fixa). */
export const EMBEDDING_DIMENSIONS = 1024;

export const SOURCE_KINDS = ["file", "url"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const SOURCE_STATUSES = ["na_fila", "processando", "pronto", "erro"] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

export const faqs = pgTable(
  "faqs",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("faqs_workspace_id_idx").on(t.workspaceId)],
);

export const faqEntries = pgTable(
  "faq_entries",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    faqId: uuid("faq_id")
      .notNull()
      .references(() => faqs.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    variations: text("variations").array().notNull().default(sql`'{}'::text[]`),
    answer: text("answer").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("faq_entries_workspace_id_idx").on(t.workspaceId),
    index("faq_entries_faq_id_idx").on(t.faqId),
  ],
);

export const knowledgeSources = pgTable(
  "knowledge_sources",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    faqId: uuid("faq_id")
      .notNull()
      .references(() => faqs.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: SOURCE_KINDS }).notNull(),
    title: text("title").notNull(),
    url: text("url"),
    fileKey: text("file_key"),
    mediaType: text("media_type"),
    sizeBytes: integer("size_bytes"),
    status: text("status", { enum: SOURCE_STATUSES }).notNull().default("na_fila"),
    error: text("error"),
    chunkCount: integer("chunk_count").notNull().default(0),
    indexedAt: timestamp("indexed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("knowledge_sources_workspace_id_idx").on(t.workspaceId),
    index("knowledge_sources_faq_id_idx").on(t.faqId),
  ],
);

export const knowledgeChunks = pgTable(
  "knowledge_chunks",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    faqId: uuid("faq_id")
      .notNull()
      .references(() => faqs.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id").references(() => knowledgeSources.id, { onDelete: "cascade" }),
    entryId: uuid("entry_id").references(() => faqEntries.id, { onDelete: "cascade" }),
    ord: integer("ord").notNull().default(0),
    text: text("text").notNull(),
    title: text("title"),
    page: integer("page"),
    tokens: integer("tokens").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
    embeddingModel: text("embedding_model"),
    tsv: tsvector("tsv").generatedAlwaysAs(
      sql`to_tsvector('portuguese', coalesce(title, '') || ' ' || text)`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("knowledge_chunks_workspace_id_idx").on(t.workspaceId),
    index("knowledge_chunks_faq_id_idx").on(t.faqId),
    index("knowledge_chunks_source_id_idx").on(t.sourceId),
    index("knowledge_chunks_entry_id_idx").on(t.entryId),
    index("knowledge_chunks_embedding_hnsw_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
    index("knowledge_chunks_tsv_gin_idx").using("gin", t.tsv),
  ],
);
