import { describe, expect, it } from "vitest";
import { login, owner, useTestServer } from "./helpers.ts";

const SETUP_TOKEN = "token-de-setup-de-teste-123";
const s = useTestServer({ NODE_ENV: "production", SETUP_TOKEN });

describe("cookies fora de dev", () => {
  it("cookie de sessão sai com Secure e HttpOnly", async () => {
    const setup = await s.app().inject({
      method: "POST",
      url: "/api/setup",
      headers: { "x-setup-token": SETUP_TOKEN },
      payload: owner,
    });
    expect(setup.statusCode).toBe(201);
    const res = await login(s.app());
    expect(res.statusCode).toBe(200);
    const raw = [res.headers["set-cookie"]].flat().join("\n");
    expect(raw).toMatch(/session_token=/);
    expect(raw).toMatch(/;\s*Secure/i);
    expect(raw).toMatch(/HttpOnly/i);
  });
});
