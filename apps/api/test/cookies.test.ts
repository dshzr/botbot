import { describe, expect, it } from "vitest";
import { login, owner, useTestServer } from "./helpers.ts";

const s = useTestServer({ NODE_ENV: "production" });

describe("cookies fora de dev", () => {
  it("cookie de sessão sai com Secure e HttpOnly", async () => {
    const setup = await s.app().inject({ method: "POST", url: "/api/setup", payload: owner });
    expect(setup.statusCode).toBe(201);
    const res = await login(s.app());
    expect(res.statusCode).toBe(200);
    const raw = [res.headers["set-cookie"]].flat().join("\n");
    expect(raw).toMatch(/session_token=/);
    expect(raw).toMatch(/;\s*Secure/i);
    expect(raw).toMatch(/HttpOnly/i);
  });
});
