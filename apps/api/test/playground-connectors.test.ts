import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGuardedFetch, type LookupAll } from "@botbot/agent";
import { encryptSecret, loadMasterKeys } from "@botbot/core";
import { agentRuns, eq, scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

const MASTER = randomBytes(32).toString("base64");
const keys = loadMasterKeys({ BOTBOT_MASTER_KEY: MASTER });
const SECRET = "tok-loja-segredo-9931";

const lookup: LookupAll = async (host) => {
  if (host.endsWith(".exemplo.test")) return [{ address: "127.0.0.1" }];
  throw new Error("ENOTFOUND");
};
const connectorFetch = createGuardedFetch({
  allowPrivate: false,
  lookup,
  testOnlyAllowAddresses: ["127.0.0.1"],
});

const s = useTestServer({ BOTBOT_MASTER_KEY: MASTER }, { connectorFetch });
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

let server: Server;
let port = 0;
let hits: { url: string; auth: string | undefined }[] = [];
beforeAll(async () => {
  server = createServer((r, res) => {
    hits.push({ url: r.url ?? "", auth: r.headers.authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ pedido: "1", situacao: "enviado", eco: r.headers.authorization }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  hits = [];
});

// biome-ignore lint/suspicious/noExplicitAny: payloads SSE de teste, lidos campo a campo
type SseEvent = { event: string; data: any };
function parseSse(body: string): SseEvent[] {
  return body
    .split("\n\n")
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(":"))
    .map((chunk) => {
      const lines = chunk.split("\n");
      const event = lines.find((l) => l.startsWith("event: "))?.slice(7) ?? "message";
      const data = lines
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      return { event, data: JSON.parse(data) };
    });
}
const msg = (text: string) => ({ role: "contact", text, at: new Date().toISOString() });

const schema = {
  type: "object",
  properties: { pedido: { type: "string" } },
  required: ["pedido"],
};

async function lojaTools(workspaceId: string) {
  const sc = scoped(s.db(), workspaceId);
  const c = await sc.connectors.insert({
    kind: "http",
    name: "Loja",
    allowedHosts: ["api.exemplo.test"],
    secrets: { token: { encrypted: encryptSecret(SECRET, keys), preview: "••••9931" } },
  });
  const tools = await sc.connectorTools.replaceForConnector(c.id, [
    {
      name: "pedido",
      description: "Consulta um pedido",
      inputSchema: schema,
      method: "GET",
      urlTemplate: `http://api.exemplo.test:${port}/pedidos/{{pedido}}`,
      headers: [{ name: "Authorization", value: null, secretRef: "token" }],
    },
    {
      name: "desligada",
      inputSchema: schema,
      enabled: false,
      method: "GET",
      urlTemplate: `http://api.exemplo.test:${port}/desligada/{{pedido}}`,
    },
  ]);
  const id = (n: string) => tools?.find((t) => t.name === n)?.id as string;
  return { pedido: id("pedido"), desligada: id("desligada") };
}

async function attendant(toolIds: string[]) {
  const provider = await req({
    method: "POST",
    url: "/api/providers",
    payload: { kind: "fake", name: `F${Math.random()}` },
  });
  const created = (
    await req({ method: "POST", url: "/api/attendants", payload: { name: "A" } })
  ).json();
  const config = structuredClone(created.config);
  config.model = { ...config.model, providerId: provider.json().id, model: "eco" };
  config.tools.connectorToolIds = toolIds;
  const put = await req({
    method: "PUT",
    url: `/api/attendants/${created.id}`,
    payload: { config },
  });
  return { id: created.id as string, config, put };
}

const play = (id: string, text: string) =>
  req({
    method: "POST",
    url: `/api/attendants/${id}/playground`,
    payload: { messages: [msg(text)] },
  });

describe("ferramentas de conector na janela de teste", () => {
  it('#ferramenta:loja__pedido {"pedido":"1"} chama o servidor; passo sem segredo no SSE, no banco e nos logs', async () => {
    const t = await lojaTools(o.workspaceId());
    const a = await attendant([t.pedido]);
    expect(a.put.statusCode).toBe(200);
    const res = await play(a.id, '#ferramenta:loja__pedido {"pedido":"1"}');
    expect(res.statusCode).toBe(200);
    expect(hits).toEqual([{ url: "/pedidos/1", auth: SECRET }]);
    const events = parseSse(res.body);
    const step = events.find((e) => e.event === "step")?.data;
    expect(step).toMatchObject({
      name: "loja__pedido",
      input: { pedido: "1" },
      output: { status: 200, body: { situacao: "enviado", eco: "[segredo]" } },
      error: null,
    });
    expect(res.body).not.toContain(SECRET);
    const [run] = await s.db().select().from(agentRuns).where(eq(agentRuns.attendantId, a.id));
    expect(run?.steps?.[0]).toMatchObject({ name: "loja__pedido" });
    expect(JSON.stringify(run)).not.toContain(SECRET);
    expect(s.logs.text).not.toContain(SECRET);
  });

  it("ferramenta desabilitada não é oferecida (chamada vira ferramenta desconhecida, sem requisição)", async () => {
    const t = await lojaTools(o.workspaceId());
    const a = await attendant([t.desligada]);
    expect(a.put.statusCode).toBe(200);
    const res = await play(a.id, '#ferramenta:loja__desligada {"pedido":"1"}');
    expect(res.statusCode).toBe(200);
    expect(hits).toEqual([]);
    expect(parseSse(res.body).find((e) => e.event === "step")).toBeUndefined();
  });

  it("PUT com ferramenta de outro workspace, inexistente ou não UUID → 400 ferramenta_invalida", async () => {
    const other = await makeWorkspace(s.db(), "Outro");
    const alheia = await lojaTools(other.id);
    const mine = await lojaTools(o.workspaceId());
    for (const ids of [
      [alheia.pedido],
      [mine.pedido, alheia.pedido],
      ["00000000-0000-4000-8000-000000000000"],
      ["nao-e-uuid"],
    ]) {
      const a = await attendant(ids);
      expect(a.put.statusCode, JSON.stringify(ids)).toBe(400);
      expect(a.put.json()).toEqual({ error: "ferramenta_invalida" });
    }
    const ok = await attendant([mine.pedido, mine.desligada, mine.pedido]);
    expect(ok.put.statusCode).toBe(200);
  });
});
