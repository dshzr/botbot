import { eq, session } from "@botbot/db";
import { describe, expect, it } from "vitest";
import { cookieHeader, login, useOwner, useTestServer } from "./helpers.ts";

const s = useTestServer();
useOwner(s);

const DAY = 24 * 60 * 60 * 1000;

describe("renovação da sessão", () => {
  it("sessão com mais de um dia de uso é estendida e o cookie novo volta na resposta", async () => {
    const res = await login(s.app());
    const cookie = cookieHeader(res.headers["set-cookie"]);
    const token = decodeURIComponent(/session_token=([^;]+)/.exec(cookie)?.[1] ?? "").split(".")[0];
    expect(token).toBeTruthy();

    // Simula uma sessão criada há 3 dias (vence em 4).
    const old = new Date(Date.now() + 4 * DAY);
    await s
      .db()
      .update(session)
      .set({ expiresAt: old })
      .where(eq(session.token, token as string));

    const me = await s.app().inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    const raw = [me.headers["set-cookie"]].flat().filter(Boolean).join("\n");
    expect(raw).toMatch(/session_token=/);
    expect(raw).toMatch(/Max-Age=604800/i);

    const [row] = await s
      .db()
      .select()
      .from(session)
      .where(eq(session.token, token as string));
    expect(row?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
  });

  it("sessão recente não reescreve o cookie", async () => {
    const res = await login(s.app());
    const cookie = cookieHeader(res.headers["set-cookie"]);
    const me = await s.app().inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.headers["set-cookie"]).toBeUndefined();
  });
});
