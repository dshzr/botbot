import { sql } from "@botbot/db";
import { describe, expect, it } from "vitest";
import { owner, useTestServer } from "./helpers.ts";

const s = useTestServer();

describe("erros internos", () => {
  it("falha de banco → 500 genérico, sem SQL, senha nem hash na resposta ou no log", async () => {
    await s.db().execute(sql`drop table "account" cascade`);
    const res = await s.app().inject({ method: "POST", url: "/api/setup", payload: owner });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal_error" });

    const logs = s.logs.text;
    expect(logs).toContain("request failed");
    expect(logs).toContain("database query failed");
    for (const text of [res.body, logs]) {
      expect(text).not.toContain(owner.password);
      expect(text).not.toMatch(/insert into/i);
      expect(text).not.toMatch(/params/i);
      expect(text).not.toContain(owner.email);
      // hash scrypt do Better Auth: "<salt hex>:<chave hex>"
      expect(text).not.toMatch(/[0-9a-f]{32}:[0-9a-f]{64,}/);
    }
  });

  it("erro 4xx mantém a mensagem (JSON inválido → 400)", async () => {
    const res = await s.app().inject({
      method: "POST",
      url: "/api/setup",
      headers: { "content-type": "application/json" },
      payload: "{nope",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).not.toBe("internal_error");
  });
});
