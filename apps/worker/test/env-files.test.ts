import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.ts";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/x",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BOTBOT_MASTER_KEY: "abc",
  API_URL: "http://localhost:3001",
  WEB_URL: "http://localhost:3000",
  VALKEY_URL: "redis://:p@localhost:6379",
};
const s3 = {
  FILES_DRIVER: "s3",
  S3_ENDPOINT: "http://minio:9000",
  S3_BUCKET: "botbot-files",
  S3_ACCESS_KEY_ID: "id-de-teste",
  S3_SECRET_ACCESS_KEY: "segredo-que-nao-pode-vazar",
};

describe("env do worker: armazenamento de arquivos", () => {
  it("padrão disk, sem exigir nada do S3", () => {
    expect(loadEnv(base).FILES_DRIVER).toBe("disk");
  });

  it("s3 completo: região padrão us-east-1", () => {
    const env = loadEnv({ ...base, ...s3 });
    expect(env.FILES_DRIVER).toBe("s3");
    expect(env.S3_REGION).toBe("us-east-1");
  });

  it("s3 sem uma variável: falha com o nome e nunca o valor", () => {
    const { S3_ACCESS_KEY_ID: _id, ...sem } = s3;
    let message = "";
    try {
      loadEnv({ ...base, ...sem });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/S3_ACCESS_KEY_ID/);
    expect(message).not.toContain("segredo-que-nao-pode-vazar");
  });

  it("FILES_DRIVER desconhecido é recusado", () => {
    expect(() => loadEnv({ ...base, FILES_DRIVER: "ftp" })).toThrow(/FILES_DRIVER/);
  });
});
