import { describe, expect, it } from "vitest";
import { owner, useTestServer, WEB_URL } from "./helpers.ts";

const s = useTestServer({ LOGIN_RATE_LIMIT: 3 });

describe("rate limit do login", () => {
  it("trocar o X-Forwarded-For a cada tentativa não escapa do limite → 429", async () => {
    const setup = await s.app().inject({ method: "POST", url: "/api/setup", payload: owner });
    expect(setup.statusCode).toBe(201);

    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await s.app().inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: {
          origin: WEB_URL,
          "x-forwarded-for": `203.0.113.${i + 1}`,
          "x-real-ip": `198.51.100.${i + 1}`,
          forwarded: `for=192.0.2.${i + 1}`,
        },
        payload: { email: owner.email, password: `errada-${i}-xxxxx` },
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
    expect(codes.slice(3)).toEqual([429, 429]);
  });
});
