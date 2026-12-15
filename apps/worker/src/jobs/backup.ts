import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { S3Bucket } from "@botbot/files";
import { BACKUP_QUEUE, connectionFromUrl } from "@botbot/queue";
import { Worker } from "bullmq";
import type { Logger } from "pino";
import { redact, runPgTool } from "./pg.ts";

/** Quantos dumps diários ficam guardados. */
export const BACKUP_KEEP = 14;
/** Prefixo do espelho dos arquivos dentro do bucket de backup. */
export const MIRROR_PREFIX = "files-mirror/";
const DUMP_KEY = /^postgres\/(\d{4}-\d{2}-\d{2})\.dump$/;

export interface BackupDeps {
  databaseUrl: string;
  pgDumpBin: string;
  /** Fuso da data no nome do arquivo (o mesmo do cron). */
  tz: string;
  /** Bucket de backup (`BACKUP_BUCKET`). */
  backups: S3Bucket;
  /** Bucket dos arquivos com `FILES_DRIVER=s3`; `null` com disk (espelho pulado). */
  mirrorSource: S3Bucket | null;
  log: Logger;
  now?: () => Date;
  keep?: number;
}

export interface BackupResult {
  key: string;
  size: number;
  /** Dumps antigos apagados pela retenção. */
  deleted: string[];
  /** `null` quando o espelho foi pulado (arquivos em disco). */
  mirror: { copied: number; unchanged: number } | null;
}

/** `AAAA-MM-DD` no fuso dado. */
export function backupDate(now: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Backup completo: `pg_dump` para um arquivo temporário, envio ao bucket (`postgres/<data>.dump`,
 * mesmo dia sobrescreve), retenção dos 14 mais novos e espelho dos arquivos. A retenção só roda
 * depois do envio dar certo. O temporário é apagado sempre, mesmo com erro.
 */
export async function runBackup(deps: BackupDeps): Promise<BackupResult> {
  const { log } = deps;
  const started = Date.now();
  try {
    const date = backupDate((deps.now ?? (() => new Date()))(), deps.tz);
    const key = `postgres/${date}.dump`;
    const dir = await mkdtemp(join(tmpdir(), "botbot-backup-"));
    let size: number;
    try {
      const file = join(dir, "dump");
      await runPgTool(
        deps.pgDumpBin,
        ["--format=custom", "--no-owner", `--file=${file}`],
        deps.databaseUrl,
        "pg_dump",
      );
      size = (await stat(file)).size;
      await deps.backups.putObject(key, createReadStream(file), {
        contentType: "application/octet-stream",
        contentLength: size,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    log.info({ key, size }, "dump do banco enviado");

    const deleted = await applyRetention(deps.backups, deps.keep ?? BACKUP_KEEP);
    if (deleted.length > 0) log.info({ deleted }, "backups antigos apagados");

    let mirror: BackupResult["mirror"] = null;
    if (deps.mirrorSource) {
      mirror = await mirrorFiles(deps.mirrorSource, deps.backups);
      log.info(mirror, "espelho de arquivos atualizado");
    } else {
      log.info("espelho de arquivos pulado: os arquivos estão em disco (FILES_DRIVER=disk)");
    }
    log.info({ key, size, ms: Date.now() - started }, "backup concluído");
    return { key, size, deleted, mirror };
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : String(err), deps.databaseUrl);
    log.error(
      { errorType: err instanceof Error ? err.name : typeof err, message },
      "falha no backup",
    );
    if (err instanceof Error && err.message !== message) throw new Error(message);
    throw err;
  }
}

/** Apaga os `postgres/AAAA-MM-DD.dump` além dos `keep` mais novos (pela data do nome). */
async function applyRetention(bucket: S3Bucket, keep: number): Promise<string[]> {
  const dumps = (await bucket.listObjects("postgres/"))
    .map((o) => o.key)
    .filter((k) => DUMP_KEY.test(k))
    .sort()
    .reverse();
  const old = dumps.slice(keep).reverse();
  for (const key of old) await bucket.deleteObject(key);
  return old;
}

/**
 * Copia para `files-mirror/` do bucket de backup só o que falta ou mudou (ETag e tamanho).
 * Nunca apaga do espelho: um arquivo apagado por engano continua recuperável.
 */
async function mirrorFiles(
  source: S3Bucket,
  backups: S3Bucket,
): Promise<{ copied: number; unchanged: number }> {
  const mirrored = new Map(
    (await backups.listObjects(MIRROR_PREFIX)).map((o) => [o.key.slice(MIRROR_PREFIX.length), o]),
  );
  let copied = 0;
  let unchanged = 0;
  for (const obj of await source.listObjects("")) {
    const have = mirrored.get(obj.key);
    if (have && have.etag === obj.etag && have.size === obj.size) {
      unchanged++;
      continue;
    }
    await backups.copyFrom(source.name, obj.key, `${MIRROR_PREFIX}${obj.key}`);
    copied++;
  }
  return { copied, unchanged };
}

/**
 * Worker da fila `backup`: um job por vez (dois dumps ao mesmo tempo só pesariam o banco).
 * Sem novas tentativas automáticas: o próximo roda no dia seguinte e a falha fica no log.
 */
export function startBackupWorker(
  deps: Omit<BackupDeps, "now">,
  valkeyUrl: string,
  queueName = BACKUP_QUEUE,
): Worker {
  const worker = new Worker(queueName, async () => runBackup(deps), {
    connection: connectionFromUrl(valkeyUrl),
    concurrency: 1,
    // Dump grande pode demorar: renova a trava do job enquanto roda.
    lockDuration: 120_000,
  });
  worker.on("error", (err) => deps.log.error({ errorType: err.name }, "erro no worker de backup"));
  return worker;
}
