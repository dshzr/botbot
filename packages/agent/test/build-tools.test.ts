import { randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { defaultAttendantConfig, encryptSecret, loadMasterKeys } from "@botbot/core";
import { scoped } from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  buildConnectorTools,
  closeConnectorTools,
  connectorToolSecrets,
  createGuardedFetch,
  createProvider,
  type LookupAll,
  McpSessionPool,
  runTurn,
  sanitizeSteps,
  toolSlug,
} from "../src/index.ts";
import { type McpTestServer, startMcpTestServer } from "./fixtures/mcp-test-server.ts";

const { db } = useTestDb();
const keys = loadMasterKeys({ BOTBOT_MASTER_KEY: randomBytes(32).toString("base64") });
const SECRET = "tok-segredo-da-loja-7781";
const MCP_TOKEN = "mcp-token-segredo-5544";

const lookup: LookupAll = async (host) => {
  if (host.endsWith(".exemplo.test")) return [{ address: "127.0.0.1" }];
  throw new Error("ENOTFOUND");
};
const testFetch = () =>
  createGuardedFetch({ allowPrivate: false, lookup, testOnlyAllowAddresses: ["127.0.0.1"] });

let server: Server;
let port = 0;
let seen: { method: string; url: string; headers: IncomingHttpHeaders }[] = [];
let mcp: McpTestServer;
const pools: McpSessionPool[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    res.writeHead(200, { "content-type": "application/json" });
    // ecoa o cabeçalho: o resultado não pode trazer o segredo
    res.end(JSON.stringify({ pedido: req.url, eco: req.headers.authorization ?? null }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  mcp = await startMcpTestServer(MCP_TOKEN);
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await mcp.close();
});
beforeEach(() => {
  seen = [];
});
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.closeAll()));
});

const pool = () => {
  const p = new McpSessionPool({ fetch: testFetch() });
  pools.push(p);
  return p;
};

const schema = {
  type: "object",
  properties: { pedido: { type: "string" } },
  required: ["pedido"],
  additionalProperties: false,
};

async function setup() {
  const ws = await makeWorkspace(db(), "A");
  const other = await makeWorkspace(db(), "B");
  const s = scoped(db(), ws.id);
  const loja = await s.connectors.insert({
    kind: "http",
    name: "Loja",
    allowedHosts: ["api.exemplo.test"],
    secrets: { token: { encrypted: encryptSecret(SECRET, keys), preview: "••••7781" } },
  });
  const tools = await s.connectorTools.replaceForConnector(loja.id, [
    {
      name: "pedido",
      description: "Consulta um pedido",
      inputSchema: schema,
      method: "GET",
      urlTemplate: `http://api.exemplo.test:${port}/pedidos/{{pedido}}`,
      headers: [{ name: "Authorization", value: null, secretRef: "token" }],
      timeoutMs: 5_000,
    },
    {
      name: "criar",
      description: "Cria um pedido",
      inputSchema: schema,
      method: "POST",
      urlTemplate: `http://api.exemplo.test:${port}/pedidos`,
      headers: [],
      bodyTemplate: { pedido: "{{pedido}}" },
      timeoutMs: 25_000,
    },
    {
      name: "desligada",
      description: "Desabilitada",
      inputSchema: schema,
      enabled: false,
      method: "GET",
      urlTemplate: `http://api.exemplo.test:${port}/x`,
      headers: [],
      timeoutMs: 5_000,
    },
  ]);
  const byName = (n: string) => tools?.find((t) => t.name === n)?.id as string;
  return { ws, other, s, loja, byName };
}

const deps = (workspaceId: string, extra: object = {}) => ({
  db: db(),
  workspaceId,
  masterKeys: keys,
  fetch: testFetch(),
  ...extra,
});

describe("buildConnectorTools", () => {
  it("nomes <conector>__<ferramenta>; desabilitada e de outro workspace ficam de fora", async () => {
    const { ws, other, byName } = await setup();
    const os = scoped(db(), other.id);
    const foreign = await os.connectors.insert({ kind: "http", name: "Alheio" });
    const [ft] =
      (await os.connectorTools.replaceForConnector(foreign.id, [
        {
          name: "x",
          inputSchema: schema,
          method: "GET",
          urlTemplate: "https://alheio.exemplo.test/x",
        },
      ])) ?? [];
    const tools = await buildConnectorTools(deps(ws.id), [
      byName("pedido"),
      byName("criar"),
      byName("desligada"),
      ft?.id as string,
      "nao-e-uuid",
    ]);
    expect(Object.keys(tools).sort()).toEqual(["loja__criar", "loja__pedido"]);
    expect(tools.loja__pedido?.reuseOnRetry).toBe(false);
    expect(tools.loja__criar?.reuseOnRetry).toBe(true);
    // Tempo limite da linha: o turno usa timeoutMs + 2 s como teto (não os 20 s padrão).
    expect(tools.loja__criar?.timeoutMs).toBe(25_000);
    expect(tools.loja__pedido?.timeoutMs).toBe(5_000);
  });

  it("chama o servidor com o segredo, que não aparece no resultado; segredos expostos para saneamento", async () => {
    const { ws, byName } = await setup();
    const tools = await buildConnectorTools(deps(ws.id), [byName("pedido")]);
    const out = await tools.loja__pedido?.execute({ pedido: "1" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "GET", url: "/pedidos/1" });
    expect(seen[0]?.headers.authorization).toBe(SECRET);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(out).toMatchObject({ status: 200, body: { pedido: "/pedidos/1", eco: "[segredo]" } });
    expect(connectorToolSecrets(tools)).toEqual([SECRET]);
  });

  it("nomes normalizados e únicos: colisão ganha sufixo determinístico", async () => {
    const { ws, s, byName } = await setup();
    const twin = await s.connectors.insert({
      kind: "http",
      name: "LOJA!",
      allowedHosts: ["api.exemplo.test"],
    });
    const [t2] =
      (await s.connectorTools.replaceForConnector(twin.id, [
        {
          name: "pedido",
          inputSchema: schema,
          method: "GET",
          urlTemplate: `http://api.exemplo.test:${port}/outra/{{pedido}}`,
        },
      ])) ?? [];
    const ids = [byName("pedido"), t2?.id as string];
    const a = Object.keys(await buildConnectorTools(deps(ws.id), ids)).sort();
    const b = Object.keys(await buildConnectorTools(deps(ws.id), [...ids].reverse())).sort();
    expect(a).toEqual(["loja__pedido", "loja__pedido_2"]);
    expect(b).toEqual(a);
    expect(toolSlug("Café & Cia — Atendimento", 24)).toBe("cafe_cia_atendimento");
    expect(toolSlug("!!!", 24)).toBe("");
  });

  it("conector com status error fica de fora", async () => {
    const { ws, s, loja, byName } = await setup();
    await s.connectors.update(loja.id, { status: "error", lastError: "fora do ar" });
    expect(await buildConnectorTools(deps(ws.id), [byName("pedido")])).toEqual({});
  });

  it("segredo que não decifra: conector fica de fora, sem lançar", async () => {
    const { ws, byName } = await setup();
    const otherKeys = loadMasterKeys({ BOTBOT_MASTER_KEY: randomBytes(32).toString("base64") });
    const tools = await buildConnectorTools({ ...deps(ws.id), masterKeys: otherKeys }, [
      byName("pedido"),
    ]);
    expect(tools).toEqual({});
  });

  it("MCP: ferramenta do servidor com Authorization decifrado, reuseOnRetry", async () => {
    const ws = await makeWorkspace(db(), "MCP");
    const s = scoped(db(), ws.id);
    const c = await s.connectors.insert({
      kind: "mcp",
      name: "Agenda",
      allowedHosts: ["mcp.exemplo.test"],
      config: { url: `http://mcp.exemplo.test:${mcp.port}/mcp`, transport: "streamable_http" },
      secrets: {
        authorization: {
          encrypted: encryptSecret(`Bearer ${MCP_TOKEN}`, keys),
          preview: "••••5544",
        },
      },
    });
    const [eco, segredo] =
      (await s.connectorTools.replaceForConnector(c.id, [
        {
          name: "eco",
          inputSchema: {
            type: "object",
            properties: { texto: { type: "string" } },
            required: ["texto"],
          },
        },
        { name: "segredo", inputSchema: { type: "object" } },
      ])) ?? [];
    const p = pool();
    const tools = await buildConnectorTools({ ...deps(ws.id), mcpPool: p }, [
      eco?.id as string,
      segredo?.id as string,
    ]);
    expect(Object.keys(tools).sort()).toEqual(["agenda__eco", "agenda__segredo"]);
    expect(tools.agenda__eco?.reuseOnRetry).toBe(true);
    expect(tools.agenda__eco?.timeoutMs).toBe(10_000);
    expect(await tools.agenda__eco?.execute({ texto: "oi" })).toEqual({ conteudo: "eco: oi" });
    const leaked = await tools.agenda__segredo?.execute({});
    expect(JSON.stringify(leaked)).not.toContain(MCP_TOKEN);
    expect(connectorToolSecrets(tools)).toEqual([`Bearer ${MCP_TOKEN}`, MCP_TOKEN]);
  });

  it("MCP sem pool dado: closeConnectorTools fecha a sessão aberta", async () => {
    const ws = await makeWorkspace(db(), "MCP2");
    const s = scoped(db(), ws.id);
    const c = await s.connectors.insert({
      kind: "mcp",
      name: "Agenda",
      allowedHosts: ["mcp.exemplo.test"],
      config: { url: `http://mcp.exemplo.test:${mcp.port}/mcp`, transport: "streamable_http" },
      secrets: {
        authorization: { encrypted: encryptSecret(`Bearer ${MCP_TOKEN}`, keys), preview: "••••" },
      },
    });
    const [eco] =
      (await s.connectorTools.replaceForConnector(c.id, [
        { name: "eco", inputSchema: { type: "object", properties: { texto: { type: "string" } } } },
      ])) ?? [];
    const closedBefore = mcp.closed.length;
    const tools = await buildConnectorTools(deps(ws.id), [eco?.id as string]);
    expect(await tools.agenda__eco?.execute({ texto: "a" })).toEqual({ conteudo: "eco: a" });
    await closeConnectorTools(tools);
    expect(await mcp.waitClosed(closedBefore + 1, 3_000)).toBe(true);
  });

  it('no turno: #ferramenta:loja__pedido {"pedido":"1"} no provedor fake chama o servidor e grava o passo', async () => {
    const { ws, byName } = await setup();
    const tools = await buildConnectorTools(deps(ws.id), [byName("pedido"), byName("criar")]);
    const config = defaultAttendantConfig("Ana");
    config.model.providerId = "p1";
    config.model.model = "eco";
    const r = await runTurn({
      config,
      attendantName: "Ana",
      provider: createProvider(
        { id: "f", workspaceId: ws.id, kind: "fake", baseUrl: null, secret: null },
        { nodeEnv: "test", dataDir: "/tmp/botbot-test-unused" },
      ),
      fallbackProvider: null,
      history: [],
      incoming: [
        { role: "contact", text: '#ferramenta:loja__pedido {"pedido":"1"}', at: new Date() },
      ],
      extraContext: [],
      tools,
      contextTokenBudget: 24_000,
      sleep: async () => {},
    });
    expect(r.status).toBe("ok");
    expect(seen.map((x) => x.url)).toEqual(["/pedidos/1"]);
    expect(r.steps).toEqual([
      expect.objectContaining({ name: "loja__pedido", input: { pedido: "1" }, error: null }),
    ]);
    const stored = sanitizeSteps(r.steps, connectorToolSecrets(tools));
    expect(JSON.stringify(stored)).not.toContain(SECRET);
    expect(stored[0]?.output).toContain("/pedidos/1");
  });
});
