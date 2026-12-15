import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  buildMcpTool,
  createGuardedFetch,
  HttpToolConfigError,
  type LookupAll,
  listMcpTools,
  McpConnectionError,
  McpSessionPool,
  type McpToolDef,
  type McpTransportKind,
} from "../src/index.ts";
import { type McpTestServer, startMcpTestServer } from "./fixtures/mcp-test-server.ts";

const TOKEN = "mcp-TOKEN-7a6b5c4d3e2f";
const WRONG = "token-ERRADO-1q2w3e";

let srv: McpTestServer;
const pools: McpSessionPool[] = [];

const lookup: LookupAll = async (host) => {
  if (host === "metadados.exemplo.test") return [{ address: "169.254.169.254" }];
  if (host.endsWith(".exemplo.test")) return [{ address: "127.0.0.1" }];
  throw new Error(`host desconhecido no teste: ${host}`);
};
/** Fetch estrito com a porta local liberada só neste teste. */
const testFetch = () =>
  createGuardedFetch({ allowPrivate: false, lookup, testOnlyAllowAddresses: ["127.0.0.1"] });

const pool = () => {
  const p = new McpSessionPool({ fetch: testFetch() });
  pools.push(p);
  return p;
};

beforeAll(async () => {
  srv = await startMcpTestServer(TOKEN);
});
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.closeAll()));
});
afterAll(async () => {
  await srv.close();
});

const noSecret = (value: unknown, secret = TOKEN) => {
  const err = value as Error;
  const texts = [JSON.stringify(value), String(value), err?.message ?? "", err?.stack ?? ""];
  for (const t of texts) expect(t).not.toContain(secret);
};

describe.each<McpTransportKind>(["streamable_http", "sse"])("MCP remoto (%s)", (transport) => {
  const path = transport === "sse" ? "/sse" : "/mcp";
  const server = (over: Partial<McpToolDef> = {}): McpToolDef => ({
    url: `http://mcp.exemplo.test:${srv.port}${path}`,
    transport,
    authHeader: `Bearer ${TOKEN}`,
    description: "ferramenta remota",
    inputSchema: { type: "object" },
    ...over,
  });

  it("lista as ferramentas e encerra a sessão", async () => {
    const before = srv.closed.length;
    const tools = await listMcpTools(server(), { fetch: testFetch() });
    expect(tools.map((t) => t.name)).toEqual([
      "eco",
      "grande",
      "enorme",
      "imagem",
      "falha",
      "segredo",
      "lento",
      "ruidoso",
    ]);
    expect(tools[0]).toEqual({
      name: "eco",
      description: "Devolve o texto",
      inputSchema: expect.objectContaining({ type: "object", required: ["texto"] }),
    });
    expect(await srv.waitClosed(before + 1)).toBe(true);
  });

  it("chama uma ferramenta e recebe o texto", async () => {
    const tool = buildMcpTool(
      server({
        inputSchema: {
          type: "object",
          properties: { texto: { type: "string" } },
          required: ["texto"],
        },
      }),
      "eco",
      { pool: pool() },
    );
    expect(await tool.execute({ texto: "olá" })).toEqual({ conteudo: "eco: olá" });
  });

  it("autenticação errada → erro claro sem o valor do cabeçalho", async () => {
    const err = await listMcpTools(server({ authHeader: `Bearer ${WRONG}` }), {
      fetch: testFetch(),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpConnectionError);
    expect(err).toMatchObject({ code: "falha_http", status: 401 });
    expect((err as Error).message).toBe("o servidor MCP recusou a autenticação (status 401)");
    noSecret(err, WRONG);

    const tool = buildMcpTool(server({ authHeader: `Bearer ${WRONG}` }), "eco", { pool: pool() });
    const out = await tool.execute({});
    expect(out).toMatchObject({ erro: "falha_http", status: 401 });
    noSecret(out, WRONG);
  });

  it("servidor desligado → erro em até 15 s", async () => {
    const dead = createServer();
    await new Promise<void>((r) => dead.listen(0, "127.0.0.1", r));
    const deadPort = (dead.address() as AddressInfo).port;
    await new Promise<void>((r) => dead.close(() => r()));
    const started = Date.now();
    const err = await listMcpTools(server({ url: `http://mcp.exemplo.test:${deadPort}${path}` }), {
      fetch: testFetch(),
    }).catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(err).toMatchObject({
      code: "falha_http",
      message: "não foi possível falar com o servidor MCP",
    });

    const tool = buildMcpTool(
      server({ url: `http://mcp.exemplo.test:${deadPort}${path}` }),
      "eco",
      {
        pool: pool(),
      },
    );
    expect(await tool.execute({})).toMatchObject({ erro: "falha_http" });
  });

  it("servidor que não responde → tempo esgotado no limite da listagem", async () => {
    const started = Date.now();
    const err = await listMcpTools(server({ url: `http://mcp.exemplo.test:${srv.port}/mudo` }), {
      fetch: testFetch(),
      listTimeoutMs: 1_500,
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "tempo_esgotado" });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("URL privada → bloqueada sem requisição", async () => {
    const hits = srv.hits.length;
    for (const url of [
      `http://mcp.exemplo.test:${srv.port}${path}`, // resolve para 127.0.0.1
      `http://127.0.0.1:${srv.port}${path}`,
      `http://[::ffff:127.0.0.1]:${srv.port}${path}`,
      "http://metadados.exemplo.test/mcp",
      "http://169.254.169.254/mcp",
    ]) {
      // fetch de produção (modo estrito), só o DNS trocado
      const err = await listMcpTools(server({ url }), { lookup }).catch((e: unknown) => e);
      expect(err, url).toMatchObject({ code: "endereco_nao_permitido" });
      const tool = buildMcpTool(server({ url }), "eco", {
        pool: new McpSessionPool({ lookup }),
      });
      expect(await tool.execute({}), url).toMatchObject({ erro: "endereco_nao_permitido" });
    }
    expect(srv.hits.length).toBe(hits);
  });

  it("host fora de allowedHosts → dominio_nao_permitido sem requisição", async () => {
    const hits = srv.hits.length;
    const err = await listMcpTools(server({ allowedHosts: ["api.outra.com"] }), {
      fetch: testFetch(),
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "dominio_nao_permitido" });
    const tool = buildMcpTool(server({ allowedHosts: ["*.exemplo.test"] }), "eco", {
      pool: pool(),
    });
    expect(await tool.execute({ texto: "x" })).toEqual({ conteudo: "eco: x" });
    const blocked = buildMcpTool(server({ allowedHosts: ["api.outra.com"] }), "eco", {
      pool: pool(),
    });
    const before = srv.hits.length;
    expect(await blocked.execute({})).toMatchObject({ erro: "dominio_nao_permitido" });
    expect(srv.hits.length).toBe(before);
    expect(before).toBeGreaterThan(hits);
  });

  it("conteúdo acima do limite → cortado em 8000 caracteres", async () => {
    const out = (await buildMcpTool(server(), "grande", { pool: pool() }).execute({})) as {
      conteudo: string;
    };
    expect(out.conteudo).toBe(`${"a".repeat(8000)}\n[cortado]`);
  });

  it("resposta acima de 256 KB → resposta_grande_demais e a sessão é trocada", async () => {
    const p = pool();
    const started = Date.now();
    const out = await buildMcpTool(server(), "enorme", { pool: p }).execute({});
    expect(out).toMatchObject({ erro: "resposta_grande_demais" });
    expect(Date.now() - started).toBeLessThan(10_000);
    // a próxima chamada abre outra sessão e funciona
    expect(await buildMcpTool(server(), "eco", { pool: p }).execute({ texto: "ok" })).toEqual({
      conteudo: "eco: ok",
    });
  });

  it("isError do MCP → falha_ferramenta", async () => {
    expect(await buildMcpTool(server(), "falha", { pool: pool() }).execute({})).toEqual({
      erro: "falha_ferramenta",
      mensagem: "a ferramenta do servidor MCP informou um erro",
      body: "pedido não encontrado",
    });
  });

  it("imagem e recurso viram descrição curta", async () => {
    const out = await buildMcpTool(server(), "imagem", { pool: pool() }).execute({});
    expect(out).toEqual({
      conteudo: "veja:\n[imagem image/png omitida]\n[recurso file:///relatorio.pdf omitido]",
    });
  });

  it("eco da autenticação pelo servidor é redigido", async () => {
    const out = await buildMcpTool(server(), "segredo", { pool: pool() }).execute({});
    expect(out).toEqual({ conteudo: "recebi [segredo]" });
    noSecret(out);
  });

  it("argumento fora do esquema → erro de validação sem requisição", async () => {
    const tool = buildMcpTool(
      server({
        inputSchema: {
          type: "object",
          properties: { texto: { type: "string" } },
          required: ["texto"],
          additionalProperties: false,
        },
      }),
      "eco",
      { pool: pool() },
    );
    const hits = srv.hits.length;
    const out = await tool.execute({ outro: 1 });
    expect(out).toMatchObject({ erro: "argumentos_invalidos" });
    expect((out as { mensagem: string }).mensagem).toContain("texto");
    expect(srv.hits.length).toBe(hits);
  });

  it("closeAll encerra as sessões (uma por servidor), é idempotente e bloqueia novas", async () => {
    const p = pool();
    const opened = srv.opened.length;
    expect(await buildMcpTool(server(), "eco", { pool: p }).execute({ texto: "1" })).toEqual({
      conteudo: "eco: 1",
    });
    expect(await buildMcpTool(server(), "imagem", { pool: p }).execute({})).toMatchObject({
      conteudo: expect.any(String),
    });
    expect(srv.opened.length).toBe(opened + 1);
    const session = srv.opened.at(-1);
    expect(srv.closed).not.toContain(session);
    await p.closeAll();
    await p.closeAll();
    await expect.poll(() => srv.closed.includes(session ?? ""), { timeout: 5_000 }).toBe(true);
    expect(p.size).toBe(0);
    expect(await buildMcpTool(server(), "eco", { pool: p }).execute({ texto: "2" })).toMatchObject({
      erro: "falha_http",
    });
  });

  it("tempo limite da chamada → abortada, o servidor vê o cancelamento e a sessão encerrada", async () => {
    const p = pool();
    const canceled = srv.canceled;
    const opened = srv.opened.length;
    const started = Date.now();
    const out = await buildMcpTool(server({ timeoutMs: 1_000 }), "lento", { pool: p }).execute({});
    expect(out).toEqual({ erro: "tempo_esgotado", mensagem: "a ferramenta não respondeu em 1 s" });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(srv.opened.length).toBe(opened + 1);
    const session = srv.opened.at(-1) ?? "";
    await expect.poll(() => srv.closed.includes(session), { timeout: 5_000 }).toBe(true);
    await expect.poll(() => srv.canceled, { timeout: 5_000 }).toBe(canceled + 1);
    expect(p.size).toBe(0);
  });

  it("abertura pendurada: o tempo da chamada aborta a abertura e fecha a conexão", async () => {
    const p = pool();
    const { opened, closed } = srv.mudo;
    const started = Date.now();
    const out = await buildMcpTool(
      server({ url: `http://mcp.exemplo.test:${srv.port}/mudo`, timeoutMs: 1_000 }),
      "eco",
      { pool: p },
    ).execute({});
    expect(out).toMatchObject({ erro: "tempo_esgotado" });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(srv.mudo.opened).toBeGreaterThan(opened);
    // sem closeAll: a abertura já foi abortada e a conexão fechada pelo cliente
    await expect
      .poll(() => srv.mudo.closed - closed, { timeout: 2_000 })
      .toBe(srv.mudo.opened - opened);
    expect(p.size).toBe(0);
  });

  it("closeAll com abertura pendurada volta em menos de 2 s e fecha a conexão", async () => {
    const p = pool();
    const { opened, closed } = srv.mudo;
    const tool = buildMcpTool(
      server({ url: `http://mcp.exemplo.test:${srv.port}/mudo`, timeoutMs: 1_000 }),
      "eco",
      { pool: p },
    );
    // uma chamada estoura o tempo; outra ainda espera a mesma abertura quando o turno acaba
    expect(await tool.execute({})).toMatchObject({ erro: "tempo_esgotado" });
    const late = buildMcpTool(
      server({ url: `http://mcp.exemplo.test:${srv.port}/mudo`, timeoutMs: 30_000 }),
      "eco",
      { pool: p },
    ).execute({});
    await expect.poll(() => srv.mudo.opened - opened, { timeout: 5_000 }).toBeGreaterThan(1);
    const started = Date.now();
    await p.closeAll();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await late).toMatchObject({ erro: "falha_http" });
    await expect
      .poll(() => srv.mudo.closed - closed, { timeout: 2_000 })
      .toBe(srv.mudo.opened - opened);
    expect(p.size).toBe(0);
  });

  it("fluxo longo com muitas mensagens pequenas (> 256 KB no total) funciona", async () => {
    const p = pool();
    const out = await buildMcpTool(server(), "ruidoso", { pool: p }).execute({});
    expect(out).toEqual({ conteudo: "ruído: 400" });
    expect(await buildMcpTool(server(), "eco", { pool: p }).execute({ texto: "ok" })).toEqual({
      conteudo: "eco: ok",
    });
  });

  it("configuração inválida falha ao montar", () => {
    expect(() => buildMcpTool(server({ timeoutMs: 31_000 }), "eco", { pool: pool() })).toThrow(
      HttpToolConfigError,
    );
    expect(() =>
      buildMcpTool(server({ inputSchema: { type: "string" } }), "eco", { pool: pool() }),
    ).toThrow(HttpToolConfigError);
    expect(() => buildMcpTool(server({ url: "ftp://x/mcp" }), "eco", { pool: pool() })).toThrow(
      HttpToolConfigError,
    );
  });
});

describe("streamable HTTP: corpo JSON", () => {
  it("application/json acima de 256 KB com linhas em branco → resposta_grande_demais", async () => {
    const def = {
      url: `http://mcp.exemplo.test:${srv.port}/json-grande`,
      transport: "streamable_http" as const,
      authHeader: `Bearer ${TOKEN}`,
    };
    const err = await listMcpTools(def, { fetch: testFetch() }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "resposta_grande_demais" });
    const out = await buildMcpTool(
      { ...def, description: "x", inputSchema: { type: "object" } },
      "eco",
      { pool: pool() },
    ).execute({});
    expect(out).toMatchObject({ erro: "resposta_grande_demais" });
  });
});

describe("SSE: endpoint anunciado", () => {
  it("endpoint em outra origem → endereco_nao_permitido, sem POST e sem conexão pendurada", async () => {
    const closed = srv.closed.length;
    const posts = () => srv.hits.filter((h) => h === "POST /messages").length;
    const postsBefore = posts();
    const def = {
      url: `http://mcp.exemplo.test:${srv.port}/sse-outra-origem`,
      transport: "sse" as const,
      authHeader: `Bearer ${TOKEN}`,
    };
    const err = await listMcpTools(def, { fetch: testFetch() }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "endereco_nao_permitido" });
    noSecret(err);
    expect(posts()).toBe(postsBefore);
    expect(await srv.waitClosed(closed + 1)).toBe(true);
    expect(srv.closed).toContain("outra-origem");
  });
});
