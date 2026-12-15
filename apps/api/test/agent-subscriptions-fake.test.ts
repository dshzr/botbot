import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.ts";
import { testEnv, useOwner, useTestServer } from "./helpers.ts";

// R4: AGENT_SUBSCRIPTIONS_FAKE=1 (só com NODE_ENV=test) troca o provedor das assinaturas pelo
// provedor-agente falso; é o que o E2E usa para o turno, sem login real.
const s = useTestServer({ AGENT_SUBSCRIPTIONS_FAKE: true });
const o = useOwner(s);

describe("AGENT_SUBSCRIPTIONS_FAKE", () => {
  it("assinatura usa o provedor-agente falso (lista de modelos fixa)", async () => {
    for (const kind of ["claude_subscription", "chatgpt_subscription"]) {
      const created = await o.req(s.app(), {
        method: "POST",
        url: "/api/providers",
        payload: { kind, name: `Assinatura ${kind}` },
      });
      expect(created.statusCode).toBe(201);
      const res = await o.req(s.app(), {
        method: "GET",
        url: `/api/providers/${created.json().id}/models`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().models).toEqual([
        expect.objectContaining({ id: "eco", label: "Agente (teste)" }),
      ]);
    }
  });

  it("o servidor de teste usa uma pasta de dados temporária própria", () => {
    expect(s.dataDir.startsWith(tmpdir())).toBe(true);
    expect(s.dataDir).not.toBe("/tmp/botbot-test-unused-data");
    expect(existsSync(s.dataDir)).toBe(true);
  });

  it("só é aceito com NODE_ENV=test", () => {
    const {
      TRUST_PROXY,
      LOGIN_RATE_LIMIT,
      EMBEDDINGS_FAKE,
      AGENT_SUBSCRIPTIONS_FAKE,
      CONNECTOR_TEST_ALLOW_ADDRESSES: _c,
      WHATSAPP_FAKE_SOCKET: _wa,
      ...rest
    } = testEnv();
    const base = { ...rest, DATABASE_URL: "postgres://u:p@localhost:5432/db" } as NodeJS.ProcessEnv;
    expect(loadEnv({ ...base, AGENT_SUBSCRIPTIONS_FAKE: "1" }).AGENT_SUBSCRIPTIONS_FAKE).toBe(true);
    expect(() =>
      loadEnv({ ...base, NODE_ENV: "development", AGENT_SUBSCRIPTIONS_FAKE: "1" }),
    ).toThrow(/AGENT_SUBSCRIPTIONS_FAKE/);
    expect(loadEnv({ ...base, NODE_ENV: "development" }).AGENT_SUBSCRIPTIONS_FAKE).toBe(false);
  });
});
