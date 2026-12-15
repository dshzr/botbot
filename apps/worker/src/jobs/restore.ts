import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, sql } from "@botbot/db";
import { FileNotFoundError, type S3Bucket } from "@botbot/files";
import type { Logger } from "pino";
import { runPgTool } from "./pg.ts";

export class RestoreTargetNotEmptyError extends Error {
  override name = "RestoreTargetNotEmptyError";
}

export interface RestoreOptions {
  /** `AAAA-MM-DD` do backup. */
  date: string;
  /** Banco de destino, que precisa existir e estar vazio. */
  targetUrl: string;
  backups: S3Bucket;
  pgRestoreBin: string;
  log: Logger;
}

/** Tabelas de usuário no banco (qualquer schema fora dos do sistema). */
async function userTableCount(url: string): Promise<number> {
  const db = createDb(url);
  try {
    const rows = (await db.execute(
      sql`select count(*)::int as n from information_schema.tables
          where table_schema not in ('pg_catalog', 'information_schema')`,
    )) as unknown as { n: number }[];
    return rows[0]?.n ?? 0;
  } finally {
    await db.close();
  }
}

/**
 * Baixa `postgres/<data>.dump` do bucket de backup e roda `pg_restore --no-owner --exit-on-error`
 * num banco VAZIO. Com qualquer tabela no destino, recusa antes de baixar ou tocar em nada.
 */
export async function restoreBackup(o: RestoreOptions): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.date)) {
    throw new Error("data inválida: use AAAA-MM-DD, por exemplo 2026-12-14");
  }
  const tables = await userTableCount(o.targetUrl);
  if (tables > 0) {
    throw new RestoreTargetNotEmptyError(
      `o banco de destino já tem ${tables} tabela(s); a restauração só roda num banco vazio (nada foi alterado)`,
    );
  }
  const key = `postgres/${o.date}.dump`;
  const dir = await mkdtemp(join(tmpdir(), "botbot-restore-"));
  try {
    const file = join(dir, "dump");
    try {
      await o.backups.downloadToFile(key, file);
    } catch (err) {
      if (err instanceof FileNotFoundError) {
        throw new Error(`não existe backup de ${o.date} no bucket ${o.backups.name}`);
      }
      throw err;
    }
    o.log.info({ key }, "dump baixado; restaurando");
    // O nome do banco vem do PGDATABASE; a senha só pelo PGPASSWORD.
    const dbName = new URL(o.targetUrl).pathname.replace(/^\//, "");
    await runPgTool(
      o.pgRestoreBin,
      ["--no-owner", "--exit-on-error", `--dbname=${decodeURIComponent(dbName)}`, file],
      o.targetUrl,
      "pg_restore",
    );
    o.log.info({ key }, "restauração concluída");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
