// Restauração de um backup diário: `scripts/restore-backup.sh <AAAA-MM-DD> [DATABASE_URL_DESTINO]`.
// Banco de destino: RESTORE_DATABASE_URL (o script põe o 2º argumento aqui) ou DATABASE_URL.
// Lê S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, BACKUP_BUCKET e PG_RESTORE_BIN.
// Saída: 0 ok, 1 erro, 2 destino não vazio (nada alterado), 64 uso errado.
import { createS3Bucket, s3OptionsFromEnv } from "@botbot/files";
import { pino } from "pino";
import { redact } from "./jobs/pg.ts";
import { RestoreTargetNotEmptyError, restoreBackup } from "./jobs/restore.ts";

const [date, extra] = process.argv.slice(2);
if (!date || extra) {
  process.stderr.write("uso: scripts/restore-backup.sh <AAAA-MM-DD> [DATABASE_URL_DESTINO]\n");
  process.exit(64);
}
const targetUrl = process.env.RESTORE_DATABASE_URL || process.env.DATABASE_URL || "";
const log = pino({ level: process.env.LOG_LEVEL ?? "info" });

try {
  if (!targetUrl) throw new Error("informe o banco de destino (2º argumento ou DATABASE_URL)");
  const env = process.env;
  const backups = createS3Bucket({
    ...s3OptionsFromEnv(
      {
        S3_ENDPOINT: env.S3_ENDPOINT,
        S3_REGION: env.S3_REGION,
        S3_ACCESS_KEY_ID: env.S3_ACCESS_KEY_ID,
        S3_SECRET_ACCESS_KEY: env.S3_SECRET_ACCESS_KEY,
      },
      env.BACKUP_BUCKET || "backups",
    ),
    requestTimeoutMs: 600_000,
  });
  await restoreBackup({
    date,
    targetUrl,
    backups,
    pgRestoreBin: env.PG_RESTORE_BIN || "pg_restore",
    log,
  });
  process.exit(0);
} catch (err) {
  const message = redact(err instanceof Error ? err.message : String(err), targetUrl);
  process.stderr.write(`restauração não feita: ${message}\n`);
  process.exit(err instanceof RestoreTargetNotEmptyError ? 2 : 1);
}
