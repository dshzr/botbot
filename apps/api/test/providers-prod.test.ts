import { describe, expect, it } from "vitest";
import { cookieHeader, login, owner, useTestServer } from "./helpers.ts";

const SETUP_TOKEN = "token-de-setup-de-teste-123";
const s = useTestServer({ NODE_ENV: "production", SETUP_TOKEN });

describe("provedor fake fora de teste", () => {
  it("kind fake com NODE_ENV=production → 400", async () => {
    await s.app().inject({
      method: "POST",
      url: "/api/setup",
      headers: { "x-setup-token": SETUP_TOKEN },
      payload: owner,
    });
    const cookie = cookieHeader((await login(s.app())).headers["set-cookie"]);
    const res = await s.app().inject({
      method: "POST",
      url: "/api/providers",
      headers: { cookie },
      payload: { kind: "fake", name: "Fake" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("provider_not_allowed");
  });
});
