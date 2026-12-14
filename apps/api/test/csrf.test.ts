import { describe, expect, it } from "vitest";
import { owner, useOwner, useTestServer, WEB_URL } from "./helpers.ts";

const s = useTestServer();
const o = useOwner(s);
const req = (opts: Parameters<typeof o.req>[1]) => o.req(s.app(), opts);

const EVIL = "https://evil.example.com";

describe("CSRF (spec §11)", () => {
  it("POST com Origin diferente de WEB_URL → 403 bad_origin e nada criado", async () => {
    const res = await req({
      method: "POST",
      url: "/api/attendants",
      headers: { origin: EVIL },
      payload: { name: "Invasor" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "bad_origin" });
    const list = await req({ method: "GET", url: "/api/attendants" });
    expect(JSON.stringify(list.json())).not.toContain("Invasor");
  });

  it("PUT, PATCH e DELETE com Origin estranho → 403", async () => {
    for (const method of ["PUT", "PATCH", "DELETE"] as const) {
      const res = await req({
        method,
        url: "/api/providers/00000000-0000-0000-0000-000000000000",
        headers: { origin: EVIL },
        ...(method === "DELETE" ? {} : { payload: { name: "x" } }),
      });
      expect(res.statusCode, method).toBe(403);
      expect(res.json()).toEqual({ error: "bad_origin" });
    }
  });

  it("rota pública (setup) também verifica a origem", async () => {
    const res = await s.app().inject({
      method: "POST",
      url: "/api/setup",
      headers: { origin: EVIL },
      payload: owner,
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "bad_origin" });
  });

  it("Origin igual a WEB_URL ou ausente → passa", async () => {
    const withOrigin = await req({
      method: "POST",
      url: "/api/attendants",
      headers: { origin: WEB_URL },
      payload: { name: "Com origem" },
    });
    expect(withOrigin.statusCode).toBe(201);
    const without = await req({ method: "POST", url: "/api/attendants", payload: { name: "Sem" } });
    expect(without.statusCode).toBe(201);
  });

  it("GET com Origin estranho não é bloqueado (não muda estado)", async () => {
    const res = await req({ method: "GET", url: "/api/attendants", headers: { origin: EVIL } });
    expect(res.statusCode).toBe(200);
  });

  it("corpo text/plain ou form (requisição simples entre sites) → 415", async () => {
    for (const contentType of ["text/plain", "application/x-www-form-urlencoded"]) {
      const res = await req({
        method: "POST",
        url: "/api/attendants",
        headers: { "content-type": contentType },
        payload: JSON.stringify({ name: "Simples" }),
      });
      expect(res.statusCode, contentType).toBe(415);
      expect(res.json()).toEqual({ error: "unsupported_media_type" });
    }
  });

  it("application/json com charset é aceito; DELETE sem corpo não precisa de content-type", async () => {
    const res = await req({
      method: "POST",
      url: "/api/attendants",
      headers: { "content-type": "application/json; charset=utf-8" },
      payload: JSON.stringify({ name: "Charset" }),
    });
    expect(res.statusCode).toBe(201);
    const del = await req({
      method: "DELETE",
      url: `/api/attendants/${res.json().attendant?.id ?? res.json().id}`,
    });
    expect(del.statusCode).toBeLessThan(300);
  });

  it("rotas do Better Auth ficam de fora (ele próprio confere a origem)", async () => {
    const res = await s.app().inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: EVIL },
      payload: { email: owner.email, password: owner.password },
    });
    expect(res.json()).not.toEqual({ error: "bad_origin" });
  });
});
