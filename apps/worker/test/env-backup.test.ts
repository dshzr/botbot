import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.ts";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/x",
  BOTBOT_MASTER_KEY: "abc",
  VALKEY_URL: "redis://:p@localhost:6379",
};
const s3 = {
  S3_ENDPOINT: "http://minio:9000",
  S3_BUCKET: "botbot-files",
  S3_ACCESS_KEY_ID: "id-de-teste",
  S3_SECRET_ACCESS_KEY: "segredo-que-nao-pode-vazar",
};

describe("env do worker: backup", () => {
  it("padrões: desligado, 03:00 em São Paulo, bucket backups, pg_dump do PATH", () => {
    const env = loadEnv(base);
    expect(env.BACKUP_ENABLED).toBe(false);
    expect(env.BACKUP_CRON).toBe("0 3 * * *");
    expect(env.BACKUP_TZ).toBe("America/Sao_Paulo");
    expect(env.BACKUP_BUCKET).toBe("backups");
    expect(env.PG_DUMP_BIN).toBe("pg_dump");
  });

  it("BACKUP_ENABLED=true com S3 completo (mesmo com FILES_DRIVER=disk) passa", () => {
    const env = loadEnv({ ...base, ...s3, BACKUP_ENABLED: "true" });
    expect(env.BACKUP_ENABLED).toBe(true);
    expect(env.FILES_DRIVER).toBe("disk");
  });

  it("BACKUP_ENABLED=true sem S3: falha na partida citando os nomes, nunca os valores", () => {
    const { S3_ENDPOINT: _e, S3_SECRET_ACCESS_KEY: _s, ...partial } = s3;
    let msg = "";
    try {
      loadEnv({ ...base, ...partial, BACKUP_ENABLED: "true" });
    } catch (err) {
      msg = (err as Error).message;
    }
    expect(msg).toContain("S3_ENDPOINT: obrigatória com BACKUP_ENABLED=true");
    expect(msg).toContain("S3_SECRET_ACCESS_KEY: obrigatória com BACKUP_ENABLED=true");
    expect(msg).not.toContain("id-de-teste");
  });

  it("recusa fuso inválido e valor estranho em BACKUP_ENABLED", () => {
    expect(() => loadEnv({ ...base, BACKUP_TZ: "Marte/Olympus" })).toThrow(/BACKUP_TZ/);
    expect(() => loadEnv({ ...base, BACKUP_ENABLED: "talvez" })).toThrow(/BACKUP_ENABLED/);
  });
});
