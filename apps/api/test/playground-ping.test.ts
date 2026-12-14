import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

// Upstream no formato OpenAI que demora para responder: o turno fica aberto por um tempo.
const DELAY_MS = 400;
let upstream: Server;
let upstreamUrl = "";
beforeAll(async () => {
  upstream = createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "c1",
          object: "chat.completion",
          created: 0,
          model: "lento",
          choices: [
            { index: 0, message: { role: "assistant", content: "pronto" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    }, DELAY_MS);
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => upstream.close(() => r())));

const s = useTestServer({}, { playgroundPingMs: 50 });
const o = useOwner(s);

it("envia ': ping' enquanto o turno roda e para depois do done", async () => {
  const req = (opts: Parameters<typeof o.req>[1]) => o.req(s.app(), opts);
  const provider = await req({
    method: "POST",
    url: "/api/providers",
    payload: { kind: "openai_compatible", name: "Lento", baseUrl: upstreamUrl, secret: "k-lento" },
  });
  const a = (
    await req({ method: "POST", url: "/api/attendants", payload: { name: "Lento" } })
  ).json();
  const config = {
    ...a.config,
    model: { ...a.config.model, providerId: provider.json().id, model: "lento" },
  };
  expect(
    (await req({ method: "PUT", url: `/api/attendants/${a.id}`, payload: { config } })).statusCode,
  ).toBe(200);

  const res = await req({
    method: "POST",
    url: `/api/attendants/${a.id}/playground`,
    payload: { messages: [{ role: "contact", text: "oi", at: new Date().toISOString() }] },
  });
  expect(res.statusCode).toBe(200);
  const pings = res.body.split(": ping\n\n").length - 1;
  expect(pings).toBeGreaterThanOrEqual(2);
  expect(res.body).toContain('"text":"pronto"');
  // Nenhum ping depois do done (o intervalo foi limpo).
  expect(res.body.slice(res.body.indexOf("event: done"))).not.toContain(": ping");
});
