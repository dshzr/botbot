import { eq, memberships, workspaces } from "@botbot/db";
import { describe, expect, it } from "vitest";
import { cookieHeader, login, owner, useTestServer, WEB_URL } from "./helpers.ts";

const s = useTestServer();

describe("setup do dono", () => {
  it("GET /api/setup antes do cadastro → needsOwner: true", async () => {
    const res = await s.app().inject({ method: "GET", url: "/api/setup" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ needsOwner: true, needsToken: false });
  });

  it("POST /api/setup com corpo inválido → 400", async () => {
    const res = await s.app().inject({
      method: "POST",
      url: "/api/setup",
      payload: { ...owner, email: "não-é-email", password: "123" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/setup cria usuário, workspace e membership owner → 201", async () => {
    const res = await s.app().inject({ method: "POST", url: "/api/setup", payload: owner });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user).toMatchObject({ name: owner.name, email: owner.email });
    expect(body.workspace).toMatchObject({
      name: owner.workspaceName,
      timezone: "America/Sao_Paulo",
    });
    expect(JSON.stringify(body)).not.toContain(owner.password);

    const [m] = await s
      .db()
      .select()
      .from(memberships)
      .where(eq(memberships.workspaceId, body.workspace.id));
    expect(m).toMatchObject({ userId: body.user.id, role: "owner" });
    const ws = await s.db().select().from(workspaces);
    expect(ws).toHaveLength(1);
  });

  it("GET /api/setup depois do cadastro → needsOwner: false", async () => {
    const res = await s.app().inject({ method: "GET", url: "/api/setup" });
    expect(res.json()).toEqual({ needsOwner: false, needsToken: false });
  });

  it("segundo POST /api/setup → 403 owner_exists", async () => {
    const res = await s.app().inject({
      method: "POST",
      url: "/api/setup",
      payload: { ...owner, email: "outro@example.com" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "owner_exists" });
    expect(await s.db().select().from(workspaces)).toHaveLength(1);
  });
});

describe("login e sessão", () => {
  it("cadastro público pelo Better Auth é recusado", async () => {
    const res = await s.app().inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: WEB_URL },
      payload: { name: "Intruso", email: "intruso@example.com", password: "senha-forte-123" },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.headers["set-cookie"]).toBeUndefined();
    const again = await login(s.app(), "intruso@example.com", "senha-forte-123");
    expect(again.statusCode).toBe(401);
  });

  it("senha errada → 401 sem cookie", async () => {
    const res = await login(s.app(), owner.email, "senha-errada-999");
    expect(res.statusCode).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("GET /api/me sem cookie → 401", async () => {
    const res = await s.app().inject({ method: "GET", url: "/api/me" });
    expect(res.statusCode).toBe(401);
  });

  it("rota /api desconhecida sem cookie → 401 (não vaza o que existe)", async () => {
    const res = await s.app().inject({ method: "GET", url: "/api/qualquer-coisa" });
    expect(res.statusCode).toBe(401);
  });

  it("caminho com %XX não escapa da sessão (/%61pi/me, /%61%70%69/me) → 401", async () => {
    for (const url of ["/%61pi/me", "/%61%70%69/me", "/api/%6de"]) {
      const res = await s.app().inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(401);
      expect(res.body, url).not.toContain(owner.email);
    }
  });

  it("login com a senha certa devolve cookie httpOnly e /api/me responde", async () => {
    const res = await login(s.app());
    expect(res.statusCode).toBe(200);
    const setCookie = res.headers["set-cookie"];
    const raw = Array.isArray(setCookie) ? setCookie.join("\n") : String(setCookie);
    expect(raw).toMatch(/session_token=/);
    expect(raw).toMatch(/HttpOnly/i);

    const me = await s.app().inject({
      method: "GET",
      url: "/api/me",
      headers: { cookie: cookieHeader(setCookie) },
    });
    expect(me.statusCode).toBe(200);
    const body = me.json();
    expect(Object.keys(body.user).sort()).toEqual(["email", "id", "name"]);
    expect(body.user).toMatchObject({ name: owner.name, email: owner.email });
    expect(body.workspace).toMatchObject({
      name: owner.workspaceName,
      timezone: "America/Sao_Paulo",
    });
    expect(Object.keys(body.workspace).sort()).toEqual(["id", "name", "timezone"]);
  });

  it("logout invalida a sessão", async () => {
    const cookie = cookieHeader((await login(s.app())).headers["set-cookie"]);
    const out = await s.app().inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: { cookie, origin: WEB_URL },
    });
    expect(out.statusCode).toBe(200);
    const me = await s.app().inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it("CORS só libera WEB_URL, com credenciais", async () => {
    const ok = await s.app().inject({
      method: "OPTIONS",
      url: "/api/me",
      headers: { origin: WEB_URL, "access-control-request-method": "GET" },
    });
    expect(ok.headers["access-control-allow-origin"]).toBe(WEB_URL);
    expect(ok.headers["access-control-allow-credentials"]).toBe("true");

    const bad = await s.app().inject({
      method: "OPTIONS",
      url: "/api/me",
      headers: { origin: "https://evil.example", "access-control-request-method": "GET" },
    });
    expect(bad.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("log", () => {
  it("não registra o valor do header authorization nem do cookie", async () => {
    const token = "Bearer segredo-do-header-abc123";
    const cookieValue = "valor-do-cookie-xyz789";
    await s.app().inject({
      method: "GET",
      url: "/api/me",
      headers: { authorization: token, cookie: `better-auth.session_token=${cookieValue}` },
    });
    const text = s.logs.text;
    expect(text).toContain("/api/me");
    expect(text).toContain("[Redacted]");
    expect(text).not.toContain("segredo-do-header-abc123");
    expect(text).not.toContain(cookieValue);
  });

  it("não registra a senha enviada no login", async () => {
    await login(s.app(), owner.email, owner.password);
    expect(s.logs.text).not.toContain(owner.password);
  });
});
