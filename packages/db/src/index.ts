// Operadores do drizzle reexportados: quem consome usa a mesma instância do pacote (o pnpm
// pode instalar cópias do drizzle-orm com peers diferentes, que não se misturam nos tipos).
export { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
export { createDb, type Db, type DbExecutor } from "./client.ts";
export { newId } from "./ids.ts";
export { migrationsFolder, runMigrations } from "./migrate.ts";
export * from "./schema/index.ts";
export {
  type AttendantPatch,
  DEFAULT_MIN_SIMILARITY,
  type FaqEntryPatch,
  type FaqPatch,
  type HybridSearchInput,
  type KnowledgeSourcePatch,
  type NewFaq,
  type NewFaqEntry,
  type NewKnowledgeChunk,
  type NewKnowledgeSource,
  ParentGoneError,
  type Scoped,
  type SearchHit,
  scoped,
  type WorkspacePatch,
} from "./scoped.ts";
