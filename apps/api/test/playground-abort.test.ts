import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { agentRuns, eq } from "@botbot/db";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { useOwner, useTestServer, WEB_URL } from "./helpers.ts";

// Upstream no formato OpenAI que nunca responde: o turno só termina se for cancelado.
const upstreamRequests: IncomingMessage[] = [];
let upstreamClosed = 0;
let upstream: Server;
let upstreamUrl = "";
beforeAll(async () => {
  upstream = createServer((req) => {
    upstreamRequests.push(req);
    req.socket.on("close", () => upstreamClosed++);
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
});
afterAll(() => {
  upstream.closeAllConnections();
  return new Promise<void>((r) => upstream.close(() => r()));
});

const s = useTestServer();
const o = useOwner(s);

it("cliente fecha a conexão → turno cancelado (sem novas tentativas) e agent_runs gravado como aborted", async () => {
  const req = (opts: Parameters<typeof o.req>[1]) => o.req(s.app(), opts);
  const provider = await req({
    method: "POST",
    url: "/api/providers",
    payload: { kind: "openai_compatible", name: "Mudo", baseUrl: upstreamUrl, secret: "k-mudo" },
  });
  const fallback = await req({
    method: "POST",
    url: "/api/providers",
    payload: { kind: "fake", name: "Reserva" },
  });
  const a = (
    await req({ method: "POST", url: "/api/attendants", payload: { name: "Mudo" } })
  ).json();
  const config = {
    ...a.config,
    model: {
      ...a.config.model,
      providerId: provider.json().id,
      model: "mudo",
      fallback: { providerId: fallback.json().id, model: "eco" },
    },
  };
  expect(
    (await req({ method: "PUT", url: `/api/attendants/${a.id}`, payload: { config } })).statusCode,
  ).toBe(200);

  const address = await s.app().listen({ port: 0, host: "127.0.0.1" });
  const client = new AbortController();
  // Os cabeçalhos do SSE só saem com o primeiro byte: não esperar a resposta antes de abortar.
  const response = fetch(`${address}/api/attendants/${a.id}/playground`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: o.cookie(), origin: WEB_URL },
    body: JSON.stringify({
      messages: [{ role: "contact", text: "oi", at: new Date().toISOString() }],
    }),
    signal: client.signal,
  });
  const outcome = response.then(
    () => "respondeu",
    (err: Error) => err.name,
  );
  await vi.waitFor(() => expect(upstreamRequests).toHaveLength(1));

  client.abort();
  expect(await outcome).toBe("AbortError");

  const runs = await vi.waitFor(
    async () => {
      const rows = await s.db().select().from(agentRuns).where(eq(agentRuns.attendantId, a.id));
      expect(rows).toHaveLength(1);
      return rows;
    },
    { timeout: 4000 },
  );
  expect(runs[0]).toMatchObject({ status: "error", error: "aborted" });
  // A chamada ao upstream foi abortada e não houve nova tentativa nem reserva.
  await vi.waitFor(() => expect(upstreamClosed).toBe(1));
  expect(upstreamRequests).toHaveLength(1);
  expect(s.logs.text).toContain("playground turn finished");
});
