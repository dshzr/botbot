import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGuardedFetch, type LookupAll, UnsafeBaseUrlError } from "../src/index.ts";

let server: Server;
let base = "";
let last: { method: string; headers: IncomingMessage["headers"]; body: string } | null = null;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      last = { method: req.method ?? "", headers: req.headers, body };
      res.end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://api.exemplo.test:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const lookup: LookupAll = async () => [{ address: "127.0.0.1" }];

describe("createGuardedFetch: Request inteiro", () => {
  const f = () =>
    createGuardedFetch({ allowPrivate: false, lookup, testOnlyAllowAddresses: ["127.0.0.1"] });

  it("repassa método, cabeçalhos e corpo de um Request", async () => {
    const res = await f()(
      new Request(`${base}/x`, { method: "PUT", headers: { "x-teste": "1" }, body: '{"a":1}' }),
    );
    expect(await res.text()).toBe("ok");
    expect(last).toMatchObject({ method: "PUT", body: '{"a":1}' });
    expect(last?.headers["x-teste"]).toBe("1");
  });

  it("init sobrepõe o Request; signal do Request aborta", async () => {
    await f()(new Request(`${base}/x`, { method: "PUT", body: "a" }), {
      method: "POST",
      body: "b",
    });
    expect(last).toMatchObject({ method: "POST", body: "b" });
    const ac = new AbortController();
    ac.abort();
    await expect(f()(new Request(`${base}/x`, { signal: ac.signal }))).rejects.toThrow();
  });

  it("sem a liberação de teste, o mesmo servidor local é recusado no modo estrito", async () => {
    await expect(
      createGuardedFetch({ allowPrivate: false, lookup })(`${base}/x`),
    ).rejects.toBeInstanceOf(UnsafeBaseUrlError);
  });

  it("a liberação só cobre os endereços listados (10.x continua bloqueado)", async () => {
    const g = createGuardedFetch({
      allowPrivate: false,
      lookup: async () => [{ address: "10.0.0.1" }],
      testOnlyAllowAddresses: ["127.0.0.1"],
    });
    await expect(g("http://interno.exemplo.test/")).rejects.toBeInstanceOf(UnsafeBaseUrlError);
  });

  it("fora de teste, testOnlyAllowAddresses é recusado ao criar", () => {
    const prev = { NODE_ENV: process.env.NODE_ENV, VITEST: process.env.VITEST };
    process.env.NODE_ENV = "production";
    delete process.env.VITEST;
    try {
      expect(() => createGuardedFetch({ testOnlyAllowAddresses: ["127.0.0.1"] })).toThrow(/teste/);
    } finally {
      process.env.NODE_ENV = prev.NODE_ENV;
      if (prev.VITEST !== undefined) process.env.VITEST = prev.VITEST;
    }
  });
});
