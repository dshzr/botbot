import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import { createValkey } from "@botbot/queue";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer, valkeyUrl, WEB_URL } from "./helpers.ts";
import { usePipeline } from "./pipeline-helpers.ts";

// Harness do E2E (WHATSAPP_FAKE_SOCKET=1, só com NODE_ENV=test): as rotas só publicam no canal de
// teste; quem simula o celular é o serviço `whatsapp` em modo falso.
const p = usePipeline();
const testChannel = `${p.tag}:whatsapp:test`;
const s = useTestServer(
  { WHATSAPP_FAKE_SOCKET: true },
  { ...p.serverDeps, whatsapp: { testChannel } },
);
const o = useOwner(s);

const post = (url: string, payload: object) =>
  o.req(s.app(), {
    method: "POST",
    url,
    payload,
    headers: { origin: WEB_URL },
  } satisfies InjectOptions);

const received: Record<string, unknown>[] = [];
const sub = createValkey(valkeyUrl());
beforeAll(async () => {
  sub.on("message", (_c: string, raw: string) => void received.push(JSON.parse(raw)));
  await sub.subscribe(testChannel);
});
afterAll(async () => {
  await sub.quit();
});

async function waitFor(match: (b: Record<string, unknown>) => boolean) {
  const start = Date.now();
  while (Date.now() - start < 3000) {
    const hit = received.find(match);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 20));
  }
  return expect.fail("nada chegou no canal de teste");
}

describe("WhatsApp: harness de teste ligado", () => {
  it("scan e inbound publicam no canal de teste (202), normalizando o telefone", async () => {
    const inbox = (await post("/api/inboxes", { name: "Zap", channel: "whatsapp_qr" })).json();
    const scan = await post(`/api/test/whatsapp/${inbox.id}/scan`, {
      phone: "+55 11 98765-4321",
      name: "Loja Teste",
    });
    expect(scan.statusCode, scan.body).toBe(202);
    expect(await waitFor((b) => b.type === "scan")).toEqual({
      type: "scan",
      workspaceId: o.workspaceId(),
      inboxId: inbox.id,
      phone: "+5511987654321",
      name: "Loja Teste",
    });
    const inbound = await post(`/api/test/whatsapp/${inbox.id}/inbound`, {
      from: "+5511988887777",
      text: "Oi, tudo bem?",
      name: "Maria",
    });
    expect(inbound.statusCode, inbound.body).toBe(202);
    expect(await waitFor((b) => b.type === "inbound")).toEqual({
      type: "inbound",
      workspaceId: o.workspaceId(),
      inboxId: inbox.id,
      from: "+5511988887777",
      text: "Oi, tudo bem?",
      name: "Maria",
    });
  });

  it("valida o corpo, o canal e o workspace", async () => {
    const inbox = (await post("/api/inboxes", { name: "Zap 2", channel: "whatsapp_qr" })).json();
    const bad = await post(`/api/test/whatsapp/${inbox.id}/scan`, { phone: "123" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: "telefone_invalido" });
    const noText = await post(`/api/test/whatsapp/${inbox.id}/inbound`, {
      from: "+5511988887777",
      text: "",
    });
    expect(noText.statusCode).toBe(400);
    const widget = (await post("/api/inboxes", { name: "Site", channel: "widget" })).json();
    const wrong = await post(`/api/test/whatsapp/${widget.id}/scan`, { phone: "+5511987654321" });
    expect(wrong.statusCode).toBe(409);
    const other = await makeWorkspace(s.db(), "Outro harness");
    const alien = await scoped(s.db(), other.id).inboxes.insert({
      name: "Alheia",
      channel: "whatsapp_qr",
    });
    const res = await post(`/api/test/whatsapp/${alien.id}/scan`, { phone: "+5511987654321" });
    expect(res.statusCode).toBe(404);
  });
});
