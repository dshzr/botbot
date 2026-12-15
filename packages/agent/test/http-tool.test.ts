import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  buildHttpTool,
  createGuardedFetch,
  HttpToolConfigError,
  type HttpToolDef,
  type LookupAll,
} from "../src/index.ts";

const SECRET = "sk-SEGREDO-9f8e7d6c5b4a";

type Seen = { method: string; url: string; headers: IncomingMessage["headers"]; body: string };
let server: Server;
let port = 0;
let seen: Seen[] = [];
let slowClosed: Promise<void> = Promise.resolve();
let markSlowClosed: () => void = () => {};

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      body += c;
    });
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      const path = (req.url ?? "").split("?")[0] ?? "";
      if (path.startsWith("/pedidos/") || path === "/criar") {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(
          JSON.stringify({
            path: req.url,
            method: req.method,
            recebido: body ? JSON.parse(body) : null,
          }),
        );
      } else if (path === "/grande") {
        res.setHeader("content-type", "text/plain");
        const chunk = "x".repeat(64 * 1024);
        let sent = 0;
        const push = () => {
          while (sent < 5 * 1024 * 1024) {
            sent += chunk.length;
            if (!res.write(chunk)) return void res.once("drain", push);
          }
          res.end();
        };
        res.on("error", () => {});
        push();
      } else if (path === "/lento") {
        const timer = setTimeout(() => res.end("tarde demais"), 15_000);
        res.on("close", () => {
          clearTimeout(timer);
          markSlowClosed();
        });
      } else if (path === "/eco-segredo") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ voce_mandou: req.headers["x-api-key"], tamanho: 1 }));
      } else if (path === "/erro-com-segredo") {
        res.statusCode = 401;
        res.setHeader("content-type", "text/plain");
        res.end(`chave ${req.headers["x-api-key"]} recusada`);
      } else if (path === "/texto-longo") {
        res.setHeader("content-type", "text/plain");
        res.end("a".repeat(20_000));
      } else if (path === "/redir-metadados") {
        res.statusCode = 302;
        res.setHeader("location", "http://169.254.169.254/latest/meta-data/");
        res.end();
      } else if (path === "/redir-privado") {
        res.statusCode = 307;
        res.setHeader("location", "http://interno.exemplo.test/segredo");
        res.end();
      } else if (path === "/redir-ok") {
        res.statusCode = 302;
        res.setHeader("location", "/pedidos/depois");
        res.end();
      } else if (path === "/redir-loop") {
        res.statusCode = 302;
        res.setHeader("location", "/redir-loop");
        res.end();
      } else {
        res.statusCode = 404;
        res.end("não achei");
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  seen = [];
  slowClosed = new Promise((r) => {
    markSlowClosed = r;
  });
});

/** DNS de teste: os nomes `*.exemplo.test` resolvem como se fossem de verdade. */
const lookup: LookupAll = async (host) => {
  if (host === "metadados.exemplo.test") return [{ address: "169.254.169.254" }];
  if (host === "interno.exemplo.test") return [{ address: "10.0.0.7" }];
  if (host.endsWith("exemplo.test")) return [{ address: "127.0.0.1" }];
  throw new Error("ENOTFOUND");
};
/** Fetch estrito com o servidor local liberado SÓ neste teste. */
const testFetch = () =>
  createGuardedFetch({ allowPrivate: false, lookup, testOnlyAllowAddresses: ["127.0.0.1"] });

const def = (over: Partial<HttpToolDef> = {}): HttpToolDef => ({
  name: "consultar_pedido",
  description: "Consulta um pedido",
  inputSchema: {
    type: "object",
    properties: { pedido: { type: "string", maxLength: 40 } },
    required: ["pedido"],
    additionalProperties: false,
  },
  method: "GET",
  urlTemplate: `http://api.exemplo.test:${0}/pedidos/{{pedido}}`,
  headers: [],
  bodyTemplate: null,
  timeoutMs: 10_000,
  allowedHosts: ["api.exemplo.test"],
  ...over,
});
const url = (path: string, host = "api.exemplo.test") => `http://${host}:${port}${path}`;

describe("buildHttpTool", () => {
  it("GET: {{pedido}} = '12/34 ?x' vira 12%2F34%20%3Fx e o JSON volta parseado", async () => {
    const tool = buildHttpTool(
      def({ urlTemplate: url("/pedidos/{{pedido}}") }),
      {},
      { fetch: testFetch() },
    );
    const out = (await tool.execute({ pedido: "12/34 ?x" })) as { status: number; body: unknown };
    expect(seen[0]?.url).toBe("/pedidos/12%2F34%20%3Fx");
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ method: "GET", path: "/pedidos/12%2F34%20%3Fx" });
  });

  it("POST: corpo com aspas e quebra de linha continua JSON válido e tipado", async () => {
    const tool = buildHttpTool(
      def({
        method: "POST",
        urlTemplate: url("/criar"),
        inputSchema: {
          type: "object",
          properties: { nome: { type: "string" }, qtd: { type: "integer" } },
          required: ["nome", "qtd"],
        },
        headers: [{ name: "X-Origem", value: "botbot", secretRef: null }],
        bodyTemplate: { cliente: "{{nome}}", quantidade: "{{qtd}}", nota: "pedido de {{nome}}" },
      }),
      {},
      { fetch: testFetch() },
    );
    const nome = 'Zé "Aspas"\nLinha 2';
    const out = (await tool.execute({ nome, qtd: 4 })) as {
      status: number;
      body: { recebido: unknown };
    };
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.headers["content-type"]).toContain("application/json");
    expect(seen[0]?.headers["x-origem"]).toBe("botbot");
    expect(JSON.parse(seen[0]?.body ?? "")).toEqual({
      cliente: nome,
      quantidade: 4,
      nota: `pedido de ${nome}`,
    });
    expect(out.body.recebido).toEqual({ cliente: nome, quantidade: 4, nota: `pedido de ${nome}` });
  });

  it("host fora de allowedHosts → dominio_nao_permitido, sem requisição", async () => {
    const tool = buildHttpTool(
      def({
        urlTemplate: "http://{{host}}:" + port + "/pedidos/1",
        inputSchema: { type: "object" },
      }),
      {},
      { fetch: testFetch() },
    );
    expect(await tool.execute({ host: "outro.exemplo.test" })).toMatchObject({
      erro: "dominio_nao_permitido",
    });
    // `@` codificado no host deixa a URL inválida: nada de "usuário@host" por injeção.
    expect(await tool.execute({ host: "api.exemplo.test@outro.exemplo.test" })).toMatchObject({
      erro: "argumentos_invalidos",
    });
    expect(seen).toEqual([]);
  });

  it("*.dominio cobre subdomínios", async () => {
    const tool = buildHttpTool(
      def({
        urlTemplate: url("/pedidos/1", "loja.exemplo.test"),
        allowedHosts: ["*.exemplo.test"],
      }),
      {},
      { fetch: testFetch() },
    );
    expect(await tool.execute({ pedido: "1" })).toMatchObject({ status: 200 });
    expect(seen).toHaveLength(1);
  });

  it("{{host}} que vira 127.0.0.1 ou 169.254.169.254 (ou nome que resolve para eles) → endereco_nao_permitido", async () => {
    for (const host of ["127.0.0.1", "169.254.169.254", "metadados.exemplo.test", "localhost"]) {
      // Produção: fetch estrito padrão (sem liberação de teste), só o DNS é injetado.
      const tool = buildHttpTool(
        def({
          urlTemplate: `http://{{host}}:${port}/pedidos/1`,
          inputSchema: { type: "object" },
          allowedHosts: [host],
        }),
        {},
        { lookup },
      );
      expect(await tool.execute({ host }), host).toMatchObject({ erro: "endereco_nao_permitido" });
    }
    expect(seen).toEqual([]);
  });

  it("IPv4 mapeado em IPv6 (loopback e metadados) → endereco_nao_permitido", async () => {
    for (const host of ["[::ffff:127.0.0.1]", "[::ffff:a9fe:a9fe]", "[::1]"]) {
      const tool = buildHttpTool(
        def({
          urlTemplate: `http://${host}:${port}/pedidos/1`,
          inputSchema: { type: "object" },
          allowedHosts: [new URL(`http://${host}/`).hostname],
        }),
        {},
        { lookup },
      );
      expect(await tool.execute({}), host).toMatchObject({ erro: "endereco_nao_permitido" });
    }
    expect(seen).toEqual([]);
  });

  it("resposta de 5 MB → resposta_grande_demais ao passar de 256 KB", async () => {
    const tool = buildHttpTool(
      def({ urlTemplate: url("/grande"), inputSchema: { type: "object" } }),
      {},
      { fetch: testFetch() },
    );
    const out = await tool.execute({});
    expect(out).toMatchObject({ erro: "resposta_grande_demais" });
  });

  it("servidor que demora 15 s com limite de 10 s → tempo_esgotado e a conexão é fechada de verdade", async () => {
    const tool = buildHttpTool(
      def({ urlTemplate: url("/lento"), inputSchema: { type: "object" } }),
      {},
      { fetch: testFetch() },
    );
    const started = Date.now();
    const out = await tool.execute({});
    const ms = Date.now() - started;
    expect(out).toMatchObject({ erro: "tempo_esgotado" });
    expect(ms).toBeGreaterThanOrEqual(9_900);
    expect(ms).toBeLessThan(12_000);
    // O servidor vê a conexão fechada logo depois do aborto (bem antes dos 15 s).
    await Promise.race([
      slowClosed,
      new Promise((_, rej) => setTimeout(() => rej(new Error("conexão continuou aberta")), 1_000)),
    ]);
  }, 20_000);

  it("argumento fora do esquema → argumentos_invalidos resumido, sem requisição", async () => {
    const tool = buildHttpTool(
      def({ urlTemplate: url("/pedidos/{{pedido}}") }),
      {},
      { fetch: testFetch() },
    );
    const longo = "y".repeat(500);
    const out = (await tool.execute({ pedido: longo, extra: 1, a: 2, b: 3, c: 4, d: 5, e: 6 })) as {
      erro: string;
      mensagem: string;
    };
    expect(out.erro).toBe("argumentos_invalidos");
    expect(out.mensagem).not.toContain(longo);
    expect(out.mensagem.split("; ").length).toBeLessThanOrEqual(5);
    expect(await tool.execute({ pedido: 12 })).toMatchObject({ erro: "argumentos_invalidos" });
    expect(await tool.execute({})).toMatchObject({ erro: "argumentos_invalidos" });
    expect(seen).toEqual([]);
  });

  it("cabeçalho secreto chega ao servidor mas não aparece no resultado nem no erro", async () => {
    const headers = [{ name: "X-Api-Key", value: null, secretRef: "chave_api" }];
    const ok = buildHttpTool(
      def({ urlTemplate: url("/eco-segredo"), inputSchema: { type: "object" }, headers }),
      { chave_api: SECRET },
      { fetch: testFetch() },
    );
    const out = await ok.execute({});
    expect(seen[0]?.headers["x-api-key"]).toBe(SECRET);
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(out).toMatchObject({ status: 200, body: { voce_mandou: "[segredo]" } });

    const bad = buildHttpTool(
      def({ urlTemplate: url("/erro-com-segredo"), inputSchema: { type: "object" }, headers }),
      { chave_api: SECRET },
      { fetch: testFetch() },
    );
    const err = await bad.execute({});
    expect(err).toMatchObject({ erro: "falha_http", status: 401 });
    expect(JSON.stringify(err)).not.toContain(SECRET);
  });

  it("secretRef sem valor no mapa → erro de configuração ao montar, sem requisição", () => {
    const build = () =>
      buildHttpTool(
        def({ headers: [{ name: "Authorization", value: null, secretRef: "token" }] }),
        {},
        { fetch: testFetch() },
      );
    expect(build).toThrow(HttpToolConfigError);
    expect(build).toThrow(/token/);
  });

  it("esquema inválido e timeout fora de 1–30 s → erro ao montar", () => {
    expect(() => buildHttpTool(def({ inputSchema: { type: "nao-existe" } }), {})).toThrow(
      HttpToolConfigError,
    );
    expect(() => buildHttpTool(def({ timeoutMs: 500 }), {})).toThrow(HttpToolConfigError);
    expect(() => buildHttpTool(def({ timeoutMs: 31_000 }), {})).toThrow(HttpToolConfigError);
  });

  it("redirecionamento para endereço privado ou de metadados → endereco_nao_permitido", async () => {
    for (const path of ["/redir-metadados", "/redir-privado"]) {
      const tool = buildHttpTool(
        def({
          urlTemplate: url(path),
          inputSchema: { type: "object" },
          allowedHosts: ["api.exemplo.test", "169.254.169.254", "interno.exemplo.test"],
        }),
        {},
        { fetch: testFetch() },
      );
      expect(await tool.execute({}), path).toMatchObject({ erro: "endereco_nao_permitido" });
    }
  });

  it("redirecionamento permitido é seguido; laço para em 5 saltos", async () => {
    const ok = buildHttpTool(
      def({ urlTemplate: url("/redir-ok"), inputSchema: { type: "object" } }),
      {},
      { fetch: testFetch() },
    );
    expect(await ok.execute({})).toMatchObject({ status: 200, body: { path: "/pedidos/depois" } });
    seen = [];
    const loop = buildHttpTool(
      def({ urlTemplate: url("/redir-loop"), inputSchema: { type: "object" } }),
      {},
      { fetch: testFetch() },
    );
    expect(await loop.execute({})).toMatchObject({ erro: "falha_http" });
    expect(seen.length).toBe(6);
  });

  it("texto longo é cortado em 8000 caracteres com [cortado]", async () => {
    const tool = buildHttpTool(
      def({ urlTemplate: url("/texto-longo"), inputSchema: { type: "object" } }),
      {},
      { fetch: testFetch() },
    );
    const out = (await tool.execute({})) as { body: string };
    expect(typeof out.body).toBe("string");
    expect(out.body.startsWith("a".repeat(8000))).toBe(true);
    expect(out.body).toContain("[cortado]");
    expect(out.body.length).toBeLessThan(8000 + 20);
  });

  it("nunca lança: rede fora do ar vira falha_http", async () => {
    const tool = buildHttpTool(
      def({ urlTemplate: "http://api.exemplo.test:1/pedidos/{{pedido}}" }),
      {},
      { fetch: testFetch() },
    );
    expect(await tool.execute({ pedido: "1" })).toMatchObject({ erro: "falha_http" });
  });

  it("esquema do modelo: a ferramenta expõe um objeto Zod com as propriedades", () => {
    const tool = buildHttpTool(def(), {});
    expect(
      (tool.inputSchema as unknown as { shape: Record<string, unknown> }).shape,
    ).toHaveProperty("pedido");
    expect(tool.description).toBe("Consulta um pedido");
  });
});
