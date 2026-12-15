import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { UnsafeBaseUrlError } from "@botbot/agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectorFetchFor, loadEnv } from "../src/env.ts";
import { testEnv } from "./helpers.ts";

const base = (): NodeJS.ProcessEnv => {
  const {
    TRUST_PROXY,
    LOGIN_RATE_LIMIT,
    EMBEDDINGS_FAKE,
    AGENT_SUBSCRIPTIONS_FAKE,
    CONNECTOR_TEST_ALLOW_ADDRESSES: _c,
    WHATSAPP_FAKE_SOCKET: _wa,
    ...rest
  } = testEnv();
  return { ...rest, DATABASE_URL: "postgres://u:p@localhost:5432/db" } as NodeJS.ProcessEnv;
};

describe("CONNECTOR_TEST_ALLOW_ADDRESSES (api)", () => {
  let server: Server;
  let port: number;
  beforeAll(async () => {
    server = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((done) => server.close(() => done())));

  it("recusa subir fora de NODE_ENV=test", () => {
    for (const NODE_ENV of ["production", "development"]) {
      expect(() =>
        loadEnv({ ...base(), NODE_ENV, CONNECTOR_TEST_ALLOW_ADDRESSES: "127.0.0.1" }),
      ).toThrow(/CONNECTOR_TEST_ALLOW_ADDRESSES/);
    }
  });

  it("aceita só IPs literais", () => {
    const env = loadEnv({
      ...base(),
      NODE_ENV: "test",
      CONNECTOR_TEST_ALLOW_ADDRESSES: " 127.0.0.1, ::1 ",
    });
    expect(env.CONNECTOR_TEST_ALLOW_ADDRESSES).toEqual(["127.0.0.1", "::1"]);
    expect(() =>
      loadEnv({ ...base(), NODE_ENV: "test", CONNECTOR_TEST_ALLOW_ADDRESSES: "localhost" }),
    ).toThrow(/CONNECTOR_TEST_ALLOW_ADDRESSES/);
  });

  it("sem a variável, nada muda (fetch estrito padrão)", () => {
    expect(connectorFetchFor(loadEnv({ ...base(), NODE_ENV: "test" }))).toBeUndefined();
  });

  it("com test: libera 127.0.0.1 e continua bloqueando outro IP privado", async () => {
    const env = loadEnv({
      ...base(),
      NODE_ENV: "test",
      CONNECTOR_TEST_ALLOW_ADDRESSES: "127.0.0.1",
    });
    const f = connectorFetchFor(env);
    if (!f) throw new Error("esperava um fetch");
    const res = await f(`http://127.0.0.1:${port}/`);
    expect(await res.text()).toBe("ok");
    for (const url of ["http://10.0.0.1/", "http://169.254.169.254/", "http://192.168.0.1/"]) {
      await expect(f(url)).rejects.toBeInstanceOf(UnsafeBaseUrlError);
    }
  });
});
