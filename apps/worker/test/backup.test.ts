import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createDb, sql } from "@botbot/db";
import { useTestDb } from "@botbot/db/testing";
import { createS3Bucket, type S3Bucket } from "@botbot/files";
import { createBackupQueue, scheduleDailyBackup } from "@botbot/queue";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backupDate, runBackup } from "../src/jobs/backup.ts";
import { RestoreTargetNotEmptyError, restoreBackup } from "../src/jobs/restore.ts";
import { valkeyUrl } from "./helpers.ts";
import { useMinio } from "./minio.ts";

const minio = useMinio();
const { db, url: dbUrl } = useTestDb();

/** Logger que guarda cada linha JSON, para conferir que nenhum segredo foi parar no log. */
function captureLog() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk));
      cb();
    },
  });
  return { log: pino({ level: "debug" }, stream), text: () => lines.join("") };
}

let work: string;
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "botbot-bkptest-"));
});
afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

/**
 * `pg_dump` falso: grava argv e as variáveis PG* que recebeu em `<pasta>/argv.json` e escreve
 * um dump fictício no `--file`. Com `fail`, escreve a senha no stderr e sai com 1.
 */
async function fakePgDump(opts: { fail?: string } = {}): Promise<{ bin: string; seen: string }> {
  const dir = await mkdtemp(join(work, "pgdump-"));
  const bin = join(dir, "pg_dump");
  const seen = join(dir, "argv.json");
  await writeFile(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const pg = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("PG")));
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv.slice(2), pg, envKeys: Object.keys(process.env) }));
${
  opts.fail
    ? `process.stderr.write("pg_dump: error: connection failed: password " + ${JSON.stringify(opts.fail)} + "\\n"); process.exit(1);`
    : `const out = process.argv.find((a) => a.startsWith("--file=")).slice(7);
fs.writeFileSync(out, "PGDMP-fake-" + Date.now());`
}
`,
  );
  await chmod(bin, 0o755);
  return { bin, seen };
}

const FAKE_PASSWORD = `senha-${randomBytes(8).toString("hex")}`;
const FAKE_URL = `postgres://botbot:${FAKE_PASSWORD}@127.0.0.1:5432/botbot?sslmode=disable`;
const TZ = "America/Sao_Paulo";

async function dumpKeys(bucket: S3Bucket): Promise<string[]> {
  return (await bucket.listObjects("postgres/")).map((o) => o.key).sort();
}

describe("backupDate", () => {
  it("usa a data do fuso do backup (02:30 UTC ainda é o dia anterior em São Paulo)", () => {
    expect(backupDate(new Date("2026-12-15T02:30:00Z"), TZ)).toBe("2026-12-14");
    expect(backupDate(new Date("2026-12-15T03:30:00Z"), TZ)).toBe("2026-12-15");
  });
});

describe("runBackup (MinIO real)", () => {
  it("credenciais vão por env: a senha não aparece nos argumentos do pg_dump nem no log", async () => {
    const backups = createS3Bucket(minio.opts(minio.bucketName()));
    const { bin, seen } = await fakePgDump();
    const { log, text } = captureLog();
    const res = await runBackup({
      databaseUrl: FAKE_URL,
      pgDumpBin: bin,
      tz: TZ,
      backups,
      mirrorSource: null,
      log,
      now: () => new Date("2026-12-14T12:00:00Z"),
    });
    expect(res.key).toBe("postgres/2026-12-14.dump");
    const got = JSON.parse(await readFile(seen, "utf8"));
    expect(got.argv).toEqual(expect.arrayContaining(["--format=custom", "--no-owner"]));
    expect(JSON.stringify(got.argv)).not.toContain(FAKE_PASSWORD);
    expect(JSON.stringify(got.argv)).not.toContain("postgres://");
    expect(got.pg).toMatchObject({
      PGHOST: "127.0.0.1",
      PGPORT: "5432",
      PGUSER: "botbot",
      PGPASSWORD: FAKE_PASSWORD,
      PGDATABASE: "botbot",
      PGSSLMODE: "disable",
    });
    // O processo filho não herda o resto do ambiente do worker (S3, chave mestra...).
    expect(got.envKeys).not.toContain("DATABASE_URL");
    expect(got.envKeys).not.toContain("BOTBOT_MASTER_KEY");
    expect(text()).not.toContain(FAKE_PASSWORD);
    expect(text()).toContain("backup concluído");
    // Sem sobras no diretório temporário.
    expect((await readdir(tmpdir())).filter((n) => n.startsWith("botbot-backup-")).length).toBe(0);
  });

  it("pg_dump falha: erro claro, sem a senha no erro nem no log, nada enviado nem apagado", async () => {
    const backups = createS3Bucket(minio.opts(minio.bucketName()));
    await backups.putObject("postgres/2026-01-01.dump", new Uint8Array([1]));
    const { bin } = await fakePgDump({ fail: FAKE_PASSWORD });
    const { log, text } = captureLog();
    const err = await runBackup({
      databaseUrl: FAKE_URL,
      pgDumpBin: bin,
      tz: TZ,
      backups,
      mirrorSource: null,
      log,
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/pg_dump/);
    expect((err as Error).message).not.toContain(FAKE_PASSWORD);
    expect(text()).not.toContain(FAKE_PASSWORD);
    expect(await dumpKeys(backups)).toEqual(["postgres/2026-01-01.dump"]);
  });

  it("16 backups → ficam os 14 mais novos (pela data do nome); rodar 2x no mesmo dia sobrescreve", async () => {
    const backups = createS3Bucket(minio.opts(minio.bucketName()));
    // 15 antigos, de 2026-11-30 a 2026-12-14, gravados fora de ordem.
    const old = Array.from({ length: 15 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 10, 30 + i));
      return `postgres/${d.toISOString().slice(0, 10)}.dump`;
    });
    for (const key of [...old].reverse()) await backups.putObject(key, new Uint8Array([1]));
    // Objetos fora do padrão nunca são apagados.
    await backups.putObject("postgres/manual-antes-da-migracao.dump", new Uint8Array([1]));
    const { bin } = await fakePgDump();
    const { log } = captureLog();
    const deps = {
      databaseUrl: FAKE_URL,
      pgDumpBin: bin,
      tz: TZ,
      backups,
      mirrorSource: null,
      log,
      now: () => new Date("2026-12-15T12:00:00Z"),
    };
    const res = await runBackup(deps);
    expect(res.deleted).toEqual(["postgres/2026-11-30.dump", "postgres/2026-12-01.dump"]);
    const keys = await dumpKeys(backups);
    expect(keys.filter((k) => /\d{4}-\d{2}-\d{2}\.dump$/.test(k))).toHaveLength(14);
    expect(keys).toContain("postgres/2026-12-15.dump");
    expect(keys).toContain("postgres/2026-12-02.dump");
    expect(keys).toContain("postgres/manual-antes-da-migracao.dump");

    const before = await backups.getBytes("postgres/2026-12-15.dump");
    await new Promise((r) => setTimeout(r, 5));
    const again = await runBackup(deps);
    expect(again.deleted).toEqual([]);
    expect(await backups.getBytes("postgres/2026-12-15.dump")).not.toEqual(before);
    expect((await dumpKeys(backups)).length).toBe(keys.length);
  });

  it("upload falha: o job falha com erro visível e nada é apagado", async () => {
    const real = createS3Bucket(minio.opts(minio.bucketName()));
    const old = Array.from(
      { length: 16 },
      (_, i) => `postgres/2026-11-${String(i + 1).padStart(2, "0")}.dump`,
    );
    for (const key of old) await real.putObject(key, new Uint8Array([1]));
    const deleted: string[] = [];
    const failing: S3Bucket = {
      ...real,
      putObject: async () => {
        throw new Error(
          "O armazenamento de arquivos (S3/MinIO) está fora do ar ou não respondeu a tempo.",
        );
      },
      deleteObject: async (key) => {
        deleted.push(key);
        await real.deleteObject(key);
      },
    };
    const { bin } = await fakePgDump();
    const { log, text } = captureLog();
    await expect(
      runBackup({
        databaseUrl: FAKE_URL,
        pgDumpBin: bin,
        tz: TZ,
        backups: failing,
        mirrorSource: null,
        log,
      }),
    ).rejects.toThrow(/fora do ar/);
    expect(deleted).toEqual([]);
    expect(await dumpKeys(real)).toHaveLength(16);
    expect(text()).toContain("falha no backup");
    expect(text()).not.toContain(FAKE_PASSWORD);
  });

  it("espelho: copia para files-mirror/ só o que falta ou mudou e nunca apaga do espelho", async () => {
    const files = createS3Bucket(minio.opts(minio.bucketName()));
    const backups = createS3Bucket(minio.opts(minio.bucketName()));
    await files.putObject("ws-1/a/arquivo", new Uint8Array([1, 2, 3]));
    await files.putObject("ws-1/b/arquivo", new Uint8Array([4, 5]));
    const { bin } = await fakePgDump();
    const { log } = captureLog();
    const deps = {
      databaseUrl: FAKE_URL,
      pgDumpBin: bin,
      tz: TZ,
      backups,
      mirrorSource: files,
      log,
    };

    const first = await runBackup(deps);
    expect(first.mirror).toEqual({ copied: 2, unchanged: 0 });
    expect([...(await backups.getBytes("files-mirror/ws-1/a/arquivo"))]).toEqual([1, 2, 3]);

    // Nada mudou: nada copiado.
    expect((await runBackup(deps)).mirror).toEqual({ copied: 0, unchanged: 2 });

    // Um mudou, um novo, um apagado na origem.
    await files.putObject("ws-1/a/arquivo", new Uint8Array([7, 7, 7]));
    await files.putObject("ws-2/c/arquivo", new Uint8Array([8]));
    await files.deleteObject("ws-1/b/arquivo");
    expect((await runBackup(deps)).mirror).toEqual({ copied: 2, unchanged: 0 });
    expect([...(await backups.getBytes("files-mirror/ws-1/a/arquivo"))]).toEqual([7, 7, 7]);
    // O apagado na origem continua no espelho.
    expect([...(await backups.getBytes("files-mirror/ws-1/b/arquivo"))]).toEqual([4, 5]);
  });

  it("com FILES_DRIVER=disk o espelho é pulado e o log diz isso", async () => {
    const backups = createS3Bucket(minio.opts(minio.bucketName()));
    const { bin } = await fakePgDump();
    const { log, text } = captureLog();
    const res = await runBackup({
      databaseUrl: FAKE_URL,
      pgDumpBin: bin,
      tz: TZ,
      backups,
      mirrorSource: null,
      log,
    });
    expect(res.mirror).toBeNull();
    expect(text()).toContain("espelho de arquivos pulado");
    expect(await backups.listObjects("files-mirror/")).toEqual([]);
  });
});

describe("backup real com escritas concorrentes + restauração", () => {
  const admin = () => {
    const u = new URL(process.env.DATABASE_URL as string);
    return u;
  };
  const extraDbs: string[] = [];
  const newDbUrl = async (): Promise<string> => {
    const name = `botbot_test_${randomBytes(6).toString("hex")}`;
    const a = createDb(admin().toString());
    await a.execute(sql.raw(`CREATE DATABASE ${name}`));
    await a.close();
    extraDbs.push(name);
    const u = admin();
    u.pathname = `/${name}`;
    return u.toString();
  };
  afterAll(async () => {
    const a = createDb(admin().toString());
    for (const name of extraDbs)
      await a.execute(sql.raw(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    await a.close();
  });

  it("dump feito durante escritas restaura num banco novo com as linhas consistentes", async () => {
    await db().execute(
      sql`create table backup_probe (id bigserial primary key, pair int not null)`,
    );
    let stop = false;
    let pairs = 0;
    const writer = (async () => {
      while (!stop) {
        await db().transaction(async (tx) => {
          await tx.execute(sql`insert into backup_probe (pair) values (${pairs}), (${pairs})`);
        });
        pairs++;
      }
    })();
    await new Promise((r) => setTimeout(r, 200));

    const backups = createS3Bucket(minio.opts(minio.bucketName()));
    const { log, text } = captureLog();
    const res = await runBackup({
      databaseUrl: dbUrl(),
      pgDumpBin: process.env.PG_DUMP_BIN ?? "pg_dump",
      tz: TZ,
      backups,
      mirrorSource: null,
      log,
    });
    stop = true;
    await writer;
    expect(res.size).toBeGreaterThan(0);
    expect(pairs).toBeGreaterThan(0);
    expect(text()).not.toContain(admin().password || "\u0000");

    const target = await newDbUrl();
    const date = res.key.slice("postgres/".length, -".dump".length);
    await restoreBackup({
      date,
      targetUrl: target,
      backups,
      pgRestoreBin: process.env.PG_RESTORE_BIN ?? "pg_restore",
      log,
    });
    const t = createDb(target);
    try {
      const [row] = (await t.execute(
        sql`select count(*)::int as n, count(distinct pair)::int as p from backup_probe`,
      )) as unknown as { n: number; p: number }[];
      expect(row?.n).toBeGreaterThan(0);
      // Cada transação gravou 2 linhas: um dump consistente nunca pega só metade.
      expect(row?.n).toBe((row?.p ?? 0) * 2);
      const [ws] = (await t.execute(
        sql`select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_name = 'workspaces'`,
      )) as unknown as { n: number }[];
      expect(ws?.n).toBe(1);
    } finally {
      await t.close();
    }
  }, 60_000);

  it("restauração recusa banco de destino com tabelas e não mexe nele", async () => {
    const backups = createS3Bucket(minio.opts(minio.bucketName()));
    await backups.putObject("postgres/2026-12-14.dump", new Uint8Array([1]));
    const target = await newDbUrl();
    const t = createDb(target);
    await t.execute(sql`create table ja_existe (id int)`);
    await t.execute(sql`insert into ja_existe values (1)`);
    const { log } = captureLog();
    await expect(
      restoreBackup({
        date: "2026-12-14",
        targetUrl: target,
        backups,
        pgRestoreBin: "pg_restore",
        log,
      }),
    ).rejects.toBeInstanceOf(RestoreTargetNotEmptyError);
    const rows = (await t.execute(sql`select count(*)::int as n from ja_existe`)) as unknown as {
      n: number;
    }[];
    expect(rows[0]?.n).toBe(1);
    await t.close();
  });

  it("scripts/restore-backup.sh recusa destino com tabelas: sai com 2, não mexe e não mostra a senha", async () => {
    const target = await newDbUrl();
    const t = createDb(target);
    await t.execute(sql`create table ja_existe (id int)`);
    const script = fileURLToPath(new URL("../../../scripts/restore-backup.sh", import.meta.url));
    const res = await promisify(execFile)("sh", [script, "2026-12-14", target], {
      // S3 inalcançável: a recusa acontece antes de qualquer download.
      env: {
        PATH: process.env.PATH,
        S3_ENDPOINT: "http://127.0.0.1:9",
        S3_ACCESS_KEY_ID: "x",
        S3_SECRET_ACCESS_KEY: "y",
      },
    }).then(
      () => ({ code: 0, stderr: "" }),
      (e: { code: number; stderr: string }) => e,
    );
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("só roda num banco vazio");
    const pw = new URL(target).password;
    if (pw) expect(res.stderr).not.toContain(pw);
    const rows = (await t.execute(
      sql`select count(*)::int as n from information_schema.tables where table_schema = 'public'`,
    )) as unknown as { n: number }[];
    expect(rows[0]?.n).toBe(1);
    await t.close();
  }, 30_000);

  it("restauração recusa data inválida e backup inexistente com mensagem clara", async () => {
    const backups = createS3Bucket(minio.opts(minio.bucketName()));
    const target = await newDbUrl();
    const { log } = captureLog();
    await expect(
      restoreBackup({ date: "../x", targetUrl: target, backups, pgRestoreBin: "pg_restore", log }),
    ).rejects.toThrow(/AAAA-MM-DD/);
    await expect(
      restoreBackup({
        date: "2020-01-01",
        targetUrl: target,
        backups,
        pgRestoreBin: "pg_restore",
        log,
      }),
    ).rejects.toThrow(/não existe backup de 2020-01-01/);
  });
});

describe("agendamento", () => {
  it("BACKUP_ENABLED=false não agenda nada (e remove um agendamento antigo); true agenda backup-daily", async () => {
    const queue = createBackupQueue(valkeyUrl(), `backup-test-${randomBytes(4).toString("hex")}`);
    try {
      await scheduleDailyBackup(queue, { enabled: false, cron: "0 3 * * *", tz: TZ });
      expect(await queue.getJobSchedulers()).toEqual([]);

      await scheduleDailyBackup(queue, { enabled: true, cron: "0 3 * * *", tz: TZ });
      const list = await queue.getJobSchedulers();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ key: "backup-daily", pattern: "0 3 * * *", tz: TZ });

      // Reagendar não duplica.
      await scheduleDailyBackup(queue, { enabled: true, cron: "0 4 * * *", tz: TZ });
      expect(await queue.getJobSchedulers()).toHaveLength(1);

      await scheduleDailyBackup(queue, { enabled: false, cron: "0 3 * * *", tz: TZ });
      expect(await queue.getJobSchedulers()).toEqual([]);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});
