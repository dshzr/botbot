import { describe, expect, it } from "vitest";
import { owner, useTestServer, WEB_URL } from "./helpers.ts";

// Atrás de um proxy reverso (TRUST_PROXY=1): o IP do cliente é a entrada mais à direita do
// X-Forwarded-For (a que o proxy escreveu). Entradas à esquerda vêm do cliente e são ignoradas.
const s = useTestServer({ LOGIN_RATE_LIMIT: 3, TRUST_PROXY: 1 });

async function signIn(xff: string, i: number) {
  const res = await s.app().inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: WEB_URL, "x-forwarded-for": xff },
    payload: { email: owner.email, password: `errada-${i}-xxxxx` },
  });
  return res.statusCode;
}

describe("rate limit do login com TRUST_PROXY=1", () => {
  it("XFF forjado à esquerda não cria balde novo; o balde é do IP que o proxy viu", async () => {
    expect(
      (await s.app().inject({ method: "POST", url: "/api/setup", payload: owner })).statusCode,
    ).toBe(201);

    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push(await signIn(`6.6.6.${i + 1}, 1.2.3.4`, i));
    expect(codes).toEqual([401, 401, 401, 429, 429]);

    // Outro cliente real (outro IP escrito pelo proxy) tem o próprio balde.
    expect(await signIn("6.6.6.6, 1.2.3.5", 9)).toBe(401);
  });
});
