// Operadores do drizzle reexportados: quem consome usa a mesma instância do pacote (o pnpm
// pode instalar cópias do drizzle-orm com peers diferentes, que não se misturam nos tipos).
export { and, asc, count, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
export { createDb, type Db } from "./client.ts";
export { newId } from "./ids.ts";
export { migrationsFolder, runMigrations } from "./migrate.ts";
export * from "./schema/index.ts";
export { type Scoped, scoped } from "./scoped.ts";
