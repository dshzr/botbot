import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createGuardedFetch, type HttpToolFailure, type LookupAll } from "@botbot/agent";
import { encryptSecret, loadMasterKeys } from "@botbot/core";
import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type McpTestServer,
  startMcpTestServer,
} from "../../../packages/agent/test/fixtures/mcp-test-server.ts";
import { breaksConnector } from "../src/routes/connectors.ts";
import { useOwner, useTestServer } from "./helpers.ts";

const MASTER = randomBytes(32).toString("base64");
const keys = loadMasterKeys({ BOTBOT_MASTER_KEY: MASTER });
const SECRET = "tok-conector-segredo-5521";
const SECRET2 = "tok-conector-novo-7788";
const MCP_TOKEN = "mcp-token-segredo-3344";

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

let api: Server;
let port = 0;
let hits: { url: string; auth: string | undefined }[] = [];
let mcp: McpTestServer;

beforeAll(async () => {
  api = createServer((r, res) => {
    hits.push({ url: r.url ?? "", auth: r.headers.authorization });
    // Respostas de erro escolhidas pelo número do pedido; "lento" passa do tempo limite.
    if (r.url === "/pedidos/lento") {
      setTimeout(() => res.end("{}"), 3_000).unref();
      return;
    }
    const forced = /^\/pedidos\/(\d{3})$/.exec(r.url ?? "")?.[1];
    if (forced) {
      res.writeHead(Number(forced), { "content-type": "application/json" });
      res.end(JSON.stringify({ erro: `status ${forced}` }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    // Ecoa o cabeçalho: o teste confere que o segredo sai mascarado.
    res.end(JSON.stringify({ pedido: "1", situacao: "enviado", eco: r.headers.authorization }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  port = (api.address() as AddressInfo).port;
  mcp = await startMcpTestServer(MCP_TOKEN);
});
afterAll(async () => {
  api.closeAllConnections();
  await new Promise((r) => api.close(r));
  await mcp?.close();
});
beforeEach(() => {
  hits = [];
});

const schema = {
  type: "object",
  properties: { pedido: { type: "string" } },
  required: ["pedido"],
};
const httpBody = (over: Record<string, unknown> = {}) => ({
  kind: "http",
  name: "Loja",
  description: "API da loja",
  secrets: { token: SECRET },
  tools: [
    {
      name: "pedido",
      description: "Consulta um pedido",
      inputSchema: schema,
      method: "GET",
      urlTemplate: `http://api.exemplo.test:${port}/pedidos/{{pedido}}`,
      headers: [
        { name: "Authorization", value: null, secretRef: "token" },
        { name: "X-Origem", value: "botbot", secretRef: null },
      ],
      timeoutMs: 5000,
    },
  ],
  ...over,
});
const mcpUrl = () => `http://mcp.exemplo.test:${mcp.port}/mcp`;

async function createHttp(over: Record<string, unknown> = {}) {
  const res = await req({ method: "POST", url: "/api/connectors", payload: httpBody(over) });
  expect(res.statusCode).toBe(201);
  return res.json();
}

// Várias requisições em sequência por teste: folga para a suíte completa com a máquina carregada.
const SLOW = { timeout: 20_000 };

describe("rotas de conectores", SLOW, () => {
  it("CRUD HTTP: cria, lista, lê, altera e apaga; hosts derivados da URL", async () => {
    const created = await createHttp();
    expect(created.connector).toMatchObject({
      kind: "http",
      name: "Loja",
      description: "API da loja",
      allowedHosts: ["api.exemplo.test"],
      status: "unknown",
      lastError: null,
      secretsPreview: { token: "••••5521" },
      config: {},
      toolsCount: 1,
    });
    expect(created.tools).toEqual([
      expect.objectContaining({
        connectorId: created.connector.id,
        name: "pedido",
        enabled: true,
        method: "GET",
        timeoutMs: 5000,
        bodyTemplate: null,
        headers: [
          { name: "Authorization", value: null, secretRef: "token" },
          { name: "X-Origem", value: "botbot", secretRef: null },
        ],
      }),
    ]);
    const id = created.connector.id as string;
    const toolId = created.tools[0].id as string;

    const list = await req({ method: "GET", url: "/api/connectors" });
    expect(list.statusCode).toBe(200);
    expect(list.json().connectors.map((c: { id: string }) => c.id)).toContain(id);

    const all = await req({ method: "GET", url: "/api/connectors/tools" });
    expect(all.json().tools).toContainEqual({
      id: toolId,
      connectorId: id,
      connectorName: "Loja",
      connectorKind: "http",
      name: "pedido",
      description: "Consulta um pedido",
      enabled: true,
    });

    const got = await req({ method: "GET", url: `/api/connectors/${id}` });
    expect(got.statusCode).toBe(200);
    expect(got.json().tools[0].id).toBe(toolId);

    // Renomear mantém o id; ferramenta sem id é criada.
    const tool = created.tools[0];
    const patched = await req({
      method: "PATCH",
      url: `/api/connectors/${id}`,
      payload: {
        name: "Loja 2",
        tools: [
          { ...tool, name: "consulta_pedido", enabled: false },
          { ...tool, id: undefined, name: "outro", headers: [] },
        ],
      },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().connector.name).toBe("Loja 2");
    const byName = Object.fromEntries(
      patched.json().tools.map((t: { name: string }) => [t.name, t]),
    );
    expect(byName.consulta_pedido).toMatchObject({ id: toolId, enabled: false });
    expect(byName.outro.id).not.toBe(toolId);

    // Fora da lista: apagada.
    const only = await req({
      method: "PATCH",
      url: `/api/connectors/${id}`,
      payload: { tools: [{ ...byName.outro }] },
    });
    expect(only.json().tools.map((t: { name: string }) => t.name)).toEqual(["outro"]);

    const del = await req({ method: "DELETE", url: `/api/connectors/${id}` });
    expect(del.statusCode).toBe(204);
    expect((await req({ method: "GET", url: `/api/connectors/${id}` })).statusCode).toBe(404);
    expect((await req({ method: "DELETE", url: `/api/connectors/${id}` })).statusCode).toBe(404);
  });

  it("isolamento: conector de outro workspace e id que não é UUID → 404", async () => {
    const other = await makeWorkspace(s.db());
    const sc = scoped(s.db(), other.id);
    const c = await sc.connectors.insert({
      kind: "http",
      name: "Alheio",
      allowedHosts: ["api.exemplo.test"],
      secrets: { token: { encrypted: encryptSecret(SECRET, keys), preview: "••••5521" } },
    });
    const [t] =
      (await sc.connectorTools.replaceForConnector(c.id, [
        {
          name: "x",
          inputSchema: schema,
          method: "GET",
          urlTemplate: `http://api.exemplo.test:${port}/x`,
        },
      ])) ?? [];
    for (const opts of [
      { method: "GET", url: `/api/connectors/${c.id}` },
      { method: "PATCH", url: `/api/connectors/${c.id}`, payload: { name: "meu" } },
      { method: "DELETE", url: `/api/connectors/${c.id}` },
      { method: "POST", url: `/api/connectors/${c.id}/tools/${t?.id}/test`, payload: { args: {} } },
      { method: "GET", url: "/api/connectors/nao-e-uuid" },
    ] as InjectOptions[]) {
      const res = await req(opts);
      expect(res.statusCode, `${opts.method} ${opts.url}`).toBe(404);
      expect(res.json()).toEqual({ error: "not_found" });
    }
    const list = (await req({ method: "GET", url: "/api/connectors" })).json();
    expect(list.connectors.map((x: { id: string }) => x.id)).not.toContain(c.id);
    const tools = (await req({ method: "GET", url: "/api/connectors/tools" })).json();
    expect(tools.tools.map((x: { id: string }) => x.id)).not.toContain(t?.id);
    expect(hits).toHaveLength(0);
    expect((await sc.connectors.get(c.id))?.name).toBe("Alheio");
  });

  it("segredos: nunca voltam; PATCH troca, apaga e mantém", async () => {
    const created = await createHttp({ secrets: { token: SECRET, extra: "curto" } });
    const id = created.connector.id as string;
    expect(created.connector.secretsPreview).toEqual({ token: "••••5521", extra: "••••" });

    const keep = await req({
      method: "PATCH",
      url: `/api/connectors/${id}`,
      payload: { name: "L" },
    });
    expect(keep.json().connector.secretsPreview).toEqual({ token: "••••5521", extra: "••••" });

    const swap = await req({
      method: "PATCH",
      url: `/api/connectors/${id}`,
      payload: { secrets: { token: SECRET2, extra: null } },
    });
    expect(swap.statusCode).toBe(200);
    expect(swap.json().connector.secretsPreview).toEqual({ token: "••••7788" });

    // O segredo trocado é o que sai na chamada.
    const test = await req({
      method: "POST",
      url: `/api/connectors/${id}/tools/${created.tools[0].id}/test`,
      payload: { args: { pedido: "1" } },
    });
    expect(hits[0]?.auth).toBe(SECRET2);

    // Apagar um segredo ainda usado num cabeçalho: recusado.
    const orphan = await req({
      method: "PATCH",
      url: `/api/connectors/${id}`,
      payload: { secrets: { token: null } },
    });
    expect(orphan.statusCode).toBe(400);
    expect(orphan.json().error).toBe("dados_invalidos");

    const bodies = [
      created,
      keep.json(),
      swap.json(),
      test.json(),
      orphan.json(),
      (await req({ method: "GET", url: `/api/connectors/${id}` })).json(),
      (await req({ method: "GET", url: "/api/connectors" })).json(),
    ].map((b) => JSON.stringify(b));
    for (const b of bodies) {
      expect(b).not.toContain(SECRET);
      expect(b).not.toContain(SECRET2);
      expect(b).not.toContain("curto");
      expect(b).not.toContain("v1.");
    }
    expect(s.logs.text).not.toContain(SECRET);
    expect(s.logs.text).not.toContain(SECRET2);
  });

  it("testar: chamada OK contra servidor local, corpo com segredo mascarado, status ok", async () => {
    const created = await createHttp();
    const id = created.connector.id as string;
    const res = await req({
      method: "POST",
      url: `/api/connectors/${id}/tools/${created.tools[0].id}/test`,
      payload: { args: { pedido: "42" } },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ ok: true, status: 200, error: null });
    expect(typeof body.durationMs).toBe("number");
    expect(JSON.parse(body.body)).toEqual({ pedido: "1", situacao: "enviado", eco: "[segredo]" });
    expect(hits).toEqual([{ url: "/pedidos/42", auth: SECRET }]);
    const after = (await req({ method: "GET", url: `/api/connectors/${id}` })).json();
    expect(after.connector).toMatchObject({ status: "ok", lastError: null });

    // Argumento fora do esquema: não chama e não marca o conector com erro.
    const bad = await req({
      method: "POST",
      url: `/api/connectors/${id}/tools/${created.tools[0].id}/test`,
      payload: { args: {} },
    });
    expect(bad.json()).toMatchObject({ ok: false, status: null });
    expect(bad.json().error.erro).toBe("argumentos_invalidos");
    expect(hits).toHaveLength(1);
    expect(
      (await req({ method: "GET", url: `/api/connectors/${id}` })).json().connector.status,
    ).toBe("ok");
  });

  it("testar: host fora da lista → domínio não permitido, nada sai, conector com erro", async () => {
    const created = await createHttp({ allowedHosts: ["outra.exemplo.test"] });
    const id = created.connector.id as string;
    const res = await req({
      method: "POST",
      url: `/api/connectors/${id}/tools/${created.tools[0].id}/test`,
      payload: { args: { pedido: "1" } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: false,
      status: null,
      error: { erro: "dominio_nao_permitido", mensagem: "domínio não permitido" },
    });
    expect(hits).toHaveLength(0);
    const after = (await req({ method: "GET", url: `/api/connectors/${id}` })).json();
    expect(after.connector).toMatchObject({ status: "error", lastError: "domínio não permitido" });

    // Corrigir a lista volta o status para "unknown".
    const fixed = await req({
      method: "PATCH",
      url: `/api/connectors/${id}`,
      payload: { allowedHosts: ["api.exemplo.test"] },
    });
    expect(fixed.json().connector).toMatchObject({ status: "unknown", lastError: null });
  });

  it("testar: 404 do exemplo deixa o conector ok; 500, 401 e tempo esgotado marcam erro", async () => {
    const created = await createHttp({
      tools: [{ ...httpBody().tools[0], timeoutMs: 1000 }],
    });
    const id = created.connector.id as string;
    const run = async (pedido: string) => {
      const res = await req({
        method: "POST",
        url: `/api/connectors/${id}/tools/${created.tools[0].id}/test`,
        payload: { args: { pedido } },
      });
      expect(res.statusCode).toBe(200);
      const conn = (await req({ method: "GET", url: `/api/connectors/${id}` })).json().connector;
      return { test: res.json(), conn };
    };

    const r500 = await run("500");
    expect(r500.test).toMatchObject({ ok: false, status: 500, error: { erro: "falha_http" } });
    expect(r500.conn).toMatchObject({
      status: "error",
      lastError: "a API respondeu com status 500",
    });

    // Pedido que não existe: o servidor respondeu, o conector funciona. Erro só no resultado.
    const r404 = await run("404");
    expect(r404.test).toMatchObject({
      ok: false,
      status: 404,
      error: { erro: "falha_http", mensagem: "a API respondeu com status 404" },
    });
    expect(JSON.parse(r404.test.body)).toEqual({ erro: "status 404" });
    expect(r404.conn).toMatchObject({ status: "ok", lastError: null });
    expect((await run("422")).conn.status).toBe("ok");

    expect((await run("401")).conn).toMatchObject({ status: "error" });
    expect((await run("403")).conn).toMatchObject({ status: "error" });

    const slow = await run("lento");
    expect(slow.test).toMatchObject({ ok: false, error: { erro: "tempo_esgotado" } });
    expect(slow.conn).toMatchObject({ status: "error" });
  });

  it("breaksConnector: só falha de ligação ou configuração derruba o conector", () => {
    const f = (erro: HttpToolFailure["erro"], status?: number): HttpToolFailure => ({
      erro,
      mensagem: "x",
      ...(status === undefined ? {} : { status }),
    });
    expect(breaksConnector("http", f("falha_http", 404))).toBe(false);
    expect(breaksConnector("http", f("falha_http", 409))).toBe(false);
    expect(breaksConnector("http", f("falha_http", 401))).toBe(true);
    expect(breaksConnector("http", f("falha_http", 403))).toBe(true);
    expect(breaksConnector("http", f("falha_http", 502))).toBe(true);
    expect(breaksConnector("http", f("falha_http"))).toBe(true);
    expect(breaksConnector("http", f("tempo_esgotado"))).toBe(true);
    expect(breaksConnector("http", f("dominio_nao_permitido"))).toBe(true);
    expect(breaksConnector("http", f("endereco_nao_permitido"))).toBe(true);
    expect(breaksConnector("mcp", f("falha_ferramenta"))).toBe(false);
    // No MCP, status HTTP vem do handshake: é ligação.
    expect(breaksConnector("mcp", f("falha_http", 404))).toBe(true);
    expect(breaksConnector("mcp", f("falha_http"))).toBe(true);
  });

  it("400 dados_invalidos: nome, tempo limite, secretRef sem segredo, URL inválida", async () => {
    const tool = httpBody().tools[0] as Record<string, unknown>;
    const cases: [Record<string, unknown>, string][] = [
      [httpBody({ tools: [{ ...tool, name: "Pedido-1" }] }), "tools.0.name"],
      [httpBody({ tools: [{ ...tool, timeoutMs: 999 }] }), "tools.0.timeoutMs"],
      [httpBody({ tools: [{ ...tool, timeoutMs: 30001 }] }), "tools.0.timeoutMs"],
      [httpBody({ secrets: {} }), "tools.0.headers.0.secretRef"],
      [httpBody({ tools: [{ ...tool, urlTemplate: "ftp://x" }] }), "tools.0.urlTemplate"],
      [httpBody({ tools: [{ ...tool, urlTemplate: "http://" }] }), "tools.0.urlTemplate"],
      [httpBody({ tools: [tool, tool] }), "tools.1.name"],
      [{ kind: "mcp", name: "M", url: "nao-e-url", transport: "sse", tools: [] }, "url"],
    ];
    for (const [payload, path] of cases) {
      const res = await req({ method: "POST", url: "/api/connectors", payload });
      expect(res.statusCode, path).toBe(400);
      expect(res.json().error).toBe("dados_invalidos");
      expect(res.json().issues.map((i: { path: string }) => i.path)).toContain(path);
    }
    expect(
      (await req({ method: "GET", url: "/api/connectors" })).json().connectors,
    ).not.toContainEqual(expect.objectContaining({ name: "M" }));
  });
});

describe("conectores MCP", SLOW, () => {
  it("discover lista as ferramentas do servidor de teste", async () => {
    const res = await req({
      method: "POST",
      url: "/api/connectors/mcp/discover",
      payload: { url: mcpUrl(), transport: "streamable_http", authHeader: `Bearer ${MCP_TOKEN}` },
    });
    expect(res.statusCode).toBe(200);
    const eco = res.json().tools.find((t: { name: string }) => t.name === "eco");
    expect(eco).toEqual({
      name: "eco",
      description: "Devolve o texto",
      inputSchema: expect.objectContaining({ type: "object" }),
    });
    expect(res.body).not.toContain(MCP_TOKEN);
  });

  it("discover: sem autenticação → falha_mcp; endereço interno → endereco_nao_permitido", async () => {
    const denied = await req({
      method: "POST",
      url: "/api/connectors/mcp/discover",
      payload: { url: mcpUrl(), transport: "streamable_http" },
    });
    expect(denied.statusCode).toBe(422);
    expect(denied.json().error).toBe("falha_mcp");
    expect(typeof denied.json().mensagem).toBe("string");

    const internal = await req({
      method: "POST",
      url: "/api/connectors/mcp/discover",
      payload: { url: "http://169.254.169.254/mcp", transport: "sse" },
    });
    expect(internal.statusCode).toBe(422);
    expect(internal.json().error).toBe("endereco_nao_permitido");
  });

  it("cria MCP com as ferramentas escolhidas; authHeader vira segredo; testar chama o servidor", async () => {
    const res = await req({
      method: "POST",
      url: "/api/connectors",
      payload: {
        kind: "mcp",
        name: "Servidor",
        url: mcpUrl(),
        transport: "streamable_http",
        authHeader: `Bearer ${MCP_TOKEN}`,
        tools: [{ name: "eco", description: "ignorada", inputSchema: { type: "object" } }],
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.connector).toMatchObject({
      kind: "mcp",
      allowedHosts: ["mcp.exemplo.test"],
      config: { url: mcpUrl(), transport: "streamable_http" },
      secretsPreview: { authorization: "••••3344" },
      toolsCount: 1,
    });
    // Descrição e esquema vêm do servidor.
    expect(body.tools[0]).toMatchObject({
      name: "eco",
      description: "Devolve o texto",
      method: null,
      urlTemplate: null,
      headers: [],
    });
    expect(res.body).not.toContain(MCP_TOKEN);

    const test = await req({
      method: "POST",
      url: `/api/connectors/${body.connector.id}/tools/${body.tools[0].id}/test`,
      payload: { args: { texto: "olá" } },
    });
    expect(test.json()).toMatchObject({ ok: true, status: null, error: null });
    expect(test.json().body).toContain("eco: olá");

    // PATCH: authHeader null apaga o segredo (o servidor recusa e nada muda).
    const off = await req({
      method: "PATCH",
      url: `/api/connectors/${body.connector.id}`,
      payload: { authHeader: null },
    });
    expect(off.statusCode).toBe(422);
    expect(off.json().error).toBe("falha_mcp");
    const still = (
      await req({ method: "GET", url: `/api/connectors/${body.connector.id}` })
    ).json();
    expect(still.connector.secretsPreview).toEqual({ authorization: "••••3344" });
    expect(s.logs.text).not.toContain(MCP_TOKEN);
  });

  it("cria MCP: ferramenta que o servidor não tem → 400; servidor fora → 422 e nada gravado", async () => {
    const missing = await req({
      method: "POST",
      url: "/api/connectors",
      payload: {
        kind: "mcp",
        name: "Sem",
        url: mcpUrl(),
        transport: "streamable_http",
        authHeader: `Bearer ${MCP_TOKEN}`,
        tools: [{ name: "nao_existe" }],
      },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe("dados_invalidos");

    const down = await req({
      method: "POST",
      url: "/api/connectors",
      payload: {
        kind: "mcp",
        name: "Fora",
        url: "http://mcp.exemplo.test:1/mcp",
        transport: "streamable_http",
        tools: [{ name: "eco" }],
      },
    });
    expect(down.statusCode).toBe(422);
    expect(down.json().error).toBe("falha_mcp");
    const names = (await req({ method: "GET", url: "/api/connectors" }))
      .json()
      .connectors.map((c: { name: string }) => c.name);
    expect(names).not.toContain("Fora");
    expect(names).not.toContain("Sem");
  });
});
