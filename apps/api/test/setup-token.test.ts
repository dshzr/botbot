import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.ts";
import { owner, testEnv, useTestServer } from "./helpers.ts";

const SETUP_TOKEN = "token-de-setup-de-teste-456";
const s = useTestServer({ SETUP_TOKEN });

const post = (headers: Record<string, string> = {}) =>
  s.app().inject({ method: "POST", url: "/api/setup", headers, payload: owner });

describe("SETUP_TOKEN", () => {
  it("GET /api/setup informa que o token é exigido", async () => {
    const res = await s.app().inject({ method: "GET", url: "/api/setup" });
    expect(res.json()).toEqual({ needsOwner: true, needsToken: true });
  });

  it("sem token → 403 invalid_setup_token", async () => {
    const res = await post();
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "invalid_setup_token" });
  });

  it("token errado (inclusive de outro tamanho) → 403", async () => {
    for (const t of ["errado", `${SETUP_TOKEN}x`, SETUP_TOKEN.toUpperCase()]) {
      const res = await post({ "x-setup-token": t });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "invalid_setup_token" });
    }
  });

  it("token certo → 201; o token não aparece no log", async () => {
    const res = await post({ "x-setup-token": SETUP_TOKEN });
    expect(res.statusCode).toBe(201);
    expect(s.logs.text).not.toContain(SETUP_TOKEN);
  });
});

describe("validação do ambiente", () => {
  const base = () => {
    const { TRUST_PROXY, LOGIN_RATE_LIMIT, SETUP_TOKEN: _t, ...rest } = testEnv();
    return { ...rest, DATABASE_URL: "postgres://u:p@localhost:5432/db" } as NodeJS.ProcessEnv;
  };

  it("produção sem SETUP_TOKEN falha", () => {
    expect(() => loadEnv({ ...base(), NODE_ENV: "production" })).toThrow(/SETUP_TOKEN/);
    expect(() => loadEnv({ ...base(), NODE_ENV: "production", SETUP_TOKEN: "" })).toThrow(
      /SETUP_TOKEN/,
    );
  });

  it("produção com SETUP_TOKEN passa; dev sem ele também", () => {
    expect(loadEnv({ ...base(), NODE_ENV: "production", SETUP_TOKEN }).SETUP_TOKEN).toBe(
      SETUP_TOKEN,
    );
    const dev = loadEnv({ ...base(), NODE_ENV: "development", SETUP_TOKEN: "" });
    expect(dev.SETUP_TOKEN).toBeUndefined();
    expect(dev.TRUST_PROXY).toBe(false);
    expect(dev.LOGIN_RATE_LIMIT).toBe(5);
  });

  it("TRUST_PROXY aceita número de saltos e lista; `true` (confiar em tudo) é recusado", () => {
    expect(() => loadEnv({ ...base(), TRUST_PROXY: "true" })).toThrow(/TRUST_PROXY/);
    expect(loadEnv({ ...base(), TRUST_PROXY: "0" }).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...base(), TRUST_PROXY: "1" }).TRUST_PROXY).toBe(1);
    expect(loadEnv({ ...base(), TRUST_PROXY: "10.0.0.0/8, 127.0.0.1" }).TRUST_PROXY).toEqual([
      "10.0.0.0/8",
      "127.0.0.1",
    ]);
  });
});
