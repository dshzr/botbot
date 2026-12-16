import { isAbsolute } from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.ts";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/x",
  VALKEY_URL: "redis://:p@localhost:6379",
  BOTBOT_MASTER_KEY: "abc",
};

describe("env do worker", () => {
  it("VALKEY_CHANNEL_PREFIX: opcional, tira o `:` final e recusa espaço ou curinga", () => {
    expect(loadEnv(base).VALKEY_CHANNEL_PREFIX).toBeUndefined();
    expect(loadEnv({ ...base, VALKEY_CHANNEL_PREFIX: "qr:" }).VALKEY_CHANNEL_PREFIX).toBe("qr");
    expect(() => loadEnv({ ...base, VALKEY_CHANNEL_PREFIX: "a b" })).toThrow(
      /VALKEY_CHANNEL_PREFIX/,
    );
    expect(() => loadEnv({ ...base, VALKEY_CHANNEL_PREFIX: "db*" })).toThrow(
      /VALKEY_CHANNEL_PREFIX/,
    );
  });

  it("recusa EMBEDDINGS_FAKE fora de NODE_ENV=test", () => {
    expect(() => loadEnv({ ...base, NODE_ENV: "development", EMBEDDINGS_FAKE: "1" })).toThrow(
      /EMBEDDINGS_FAKE/,
    );
    expect(() => loadEnv({ ...base, NODE_ENV: "production", EMBEDDINGS_FAKE: "1" })).toThrow(
      /EMBEDDINGS_FAKE/,
    );
    expect(loadEnv({ ...base, NODE_ENV: "test", EMBEDDINGS_FAKE: "1" }).EMBEDDINGS_FAKE).toBe(true);
  });

  it("aplica padrões e resolve FILES_DIR relativo a partir da raiz", () => {
    const env = loadEnv(base);
    expect(env.OLLAMA_URL).toBe("http://127.0.0.1:11434/v1");
    expect(isAbsolute(env.FILES_DIR)).toBe(true);
    expect(env.FILES_DIR.endsWith("/.data/files")).toBe(true);
    expect(env.EMBEDDINGS_FAKE).toBe(false);
    expect(env.BOTBOT_DATA_DIR.endsWith("/.data")).toBe(true);
  });

  it("recusa binários falsos das assinaturas em produção", () => {
    expect(() => loadEnv({ ...base, NODE_ENV: "production", CLAUDE_BIN: "/tmp/x" })).toThrow(
      /CLAUDE_BIN/,
    );
    expect(loadEnv({ ...base, CODEX_BIN: "/tmp/x" }).CODEX_BIN).toBe("/tmp/x");
  });

  it("WORKER_TURN_CONCURRENCY: padrão 4, aceita de 1 a 32 e recusa o resto", () => {
    expect(loadEnv(base).WORKER_TURN_CONCURRENCY).toBe(4);
    expect(loadEnv({ ...base, WORKER_TURN_CONCURRENCY: "1" }).WORKER_TURN_CONCURRENCY).toBe(1);
    expect(loadEnv({ ...base, WORKER_TURN_CONCURRENCY: "32" }).WORKER_TURN_CONCURRENCY).toBe(32);
    for (const bad of ["0", "33", "2.5", "-1", "muitos"]) {
      expect(() => loadEnv({ ...base, WORKER_TURN_CONCURRENCY: bad }), bad).toThrow(
        /WORKER_TURN_CONCURRENCY/,
      );
    }
  });

  it("lista o que falta", () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL[\s\S]*VALKEY_URL[\s\S]*BOTBOT_MASTER_KEY/);
  });
});
