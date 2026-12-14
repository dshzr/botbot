import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.ts";

export type Db = ReturnType<typeof createDb>;

export function createDb(url: string) {
  const sql = postgres(url, { onnotice: () => {} });
  const db = drizzle(sql, { schema });
  return Object.assign(db, { close: () => sql.end({ timeout: 5 }) });
}

/**
 * O que `scoped` usa do banco: vale tanto o `Db` quanto a transação de `db.transaction`,
 * para que várias operações por workspace rodem numa transação só.
 */
export type DbExecutor = Pick<
  Db,
  "select" | "insert" | "update" | "delete" | "transaction" | "execute"
>;
