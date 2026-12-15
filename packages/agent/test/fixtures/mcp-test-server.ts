import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/**
 * Servidor MCP de teste (SDK oficial) numa porta efêmera em 127.0.0.1, com os dois transportes:
 * - `/mcp`: streamable HTTP com sessão;
 * - `/sse` + `/messages`: SSE antigo;
 * - `/sse-outra-origem`: anuncia um endpoint em outra origem;
 * - `/mudo`: aceita e nunca responde (conta as conexões abertas e as fechadas pelo cliente);
 * - `/json-grande`: streamable HTTP falso que responde `application/json` com mais de 256 KB,
 *   usando linhas em branco como espaço entre os tokens do JSON.
 * Exige `Authorization: Bearer <token>` em tudo. Registra sessões abertas e encerradas.
 */
export type McpTestServer = {
  port: number;
  opened: string[];
  closed: string[];
  /** Chamadas de `lento` que viram o cancelamento (sinal abortado). */
  canceled: number;
  /** Requisições recebidas (método + caminho), para conferir "nenhuma requisição". */
  hits: string[];
  /** Requisições em `/mudo` recebidas e as que o cliente já fechou. */
  mudo: { opened: number; closed: number };
  /** Espera até `closed` ter `n` itens (ou desiste em `ms`). */
  waitClosed(n: number, ms?: number): Promise<boolean>;
  close(): Promise<void>;
};

const BIG_TEXT = 20_000;
const HUGE_TEXT = 300 * 1024;
const NOISY_COUNT = 400;

/** JSON-RPC válido com mais de 300 KB de espaço em linhas em branco entre os tokens. */
function paddedJson(message: Record<string, unknown>): string {
  const pad = `${" ".repeat(1_000)}\n\n`.repeat(300);
  const json = JSON.stringify(message);
  return `${json.slice(0, -1)}${pad}}`;
}

function toolServer(state: McpTestServer): Server {
  const server = new Server(
    { name: "teste", version: "1.0.0" },
    { capabilities: { tools: {}, logging: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "eco",
        description: "Devolve o texto",
        inputSchema: {
          type: "object",
          properties: { texto: { type: "string" } },
          required: ["texto"],
        },
      },
      { name: "grande", description: "Texto longo", inputSchema: { type: "object" } },
      { name: "enorme", description: "Mais de 256 KB", inputSchema: { type: "object" } },
      { name: "imagem", description: "Texto e imagem", inputSchema: { type: "object" } },
      { name: "falha", description: "isError", inputSchema: { type: "object" } },
      { name: "segredo", description: "Ecoa a autenticação", inputSchema: { type: "object" } },
      { name: "lento", description: "Demora 15 s", inputSchema: { type: "object" } },
      { name: "ruidoso", description: "Muitas notificações", inputSchema: { type: "object" } },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    switch (request.params.name) {
      case "eco":
        return {
          content: [{ type: "text", text: `eco: ${String(request.params.arguments?.texto)}` }],
        };
      case "grande":
        return { content: [{ type: "text", text: "a".repeat(BIG_TEXT) }] };
      case "enorme":
        return { content: [{ type: "text", text: "b".repeat(HUGE_TEXT) }] };
      case "imagem":
        return {
          content: [
            { type: "text", text: "veja:" },
            { type: "image", mimeType: "image/png", data: Buffer.from("png").toString("base64") },
            {
              type: "resource",
              resource: { uri: "file:///relatorio.pdf", text: "conteúdo secreto do recurso" },
            },
          ],
        };
      case "falha":
        return { content: [{ type: "text", text: "pedido não encontrado" }], isError: true };
      case "segredo":
        return {
          content: [
            { type: "text", text: `recebi ${String(extra.requestInfo?.headers.authorization)}` },
          ],
        };
      case "lento":
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 15_000);
          extra.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            state.canceled++;
            resolve();
          });
        });
        return { content: [{ type: "text", text: "tarde demais" }] };
      case "ruidoso":
        // ~440 KB no fluxo SSE, em mensagens pequenas: o limite é por mensagem, não por fluxo.
        for (let i = 0; i < NOISY_COUNT; i++) {
          await extra.sendNotification({
            method: "notifications/message",
            params: { level: "info", data: `${i} ${"r".repeat(1_100)}` },
          });
        }
        return { content: [{ type: "text", text: `ruído: ${NOISY_COUNT}` }] };
      default:
        return { content: [{ type: "text", text: "ferramenta desconhecida" }], isError: true };
    }
  });
  return server;
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      body += c;
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : undefined);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export async function startMcpTestServer(token: string): Promise<McpTestServer> {
  const streamable = new Map<string, StreamableHTTPServerTransport>();
  const sse = new Map<string, SSEServerTransport>();
  const sockets = new Set<Socket>();
  let waiters: (() => void)[] = [];
  const state: McpTestServer = {
    port: 0,
    opened: [],
    closed: [],
    canceled: 0,
    hits: [],
    mudo: { opened: 0, closed: 0 },
    waitClosed: (n, ms = 5_000) =>
      new Promise((resolve) => {
        if (state.closed.length >= n) return resolve(true);
        const timer = setTimeout(() => resolve(state.closed.length >= n), ms);
        const check = () => {
          if (state.closed.length >= n) {
            clearTimeout(timer);
            resolve(true);
          } else waiters.push(check);
        };
        waiters.push(check);
      }),
    close: async () => {},
  };
  const markClosed = (id: string) => {
    if (state.closed.includes(id)) return;
    state.closed.push(id);
    const pending = waiters;
    waiters = [];
    for (const w of pending) w();
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    state.hits.push(`${req.method} ${url.pathname}`);
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ erro: `token recusado: ${String(req.headers.authorization)}` }));
      return;
    }
    if (url.pathname === "/mudo") {
      // nunca responde; conta quando o cliente desiste e fecha a conexão
      state.mudo.opened++;
      res.on("close", () => state.mudo.closed++);
      return;
    }
    if (url.pathname === "/json-grande") {
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const msg = (await readJson(req)) as {
        id?: number | string;
        method?: string;
        params?: { protocolVersion?: string };
      };
      if (msg.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const result =
        msg.method === "initialize"
          ? {
              protocolVersion: msg.params?.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "json-grande", version: "1.0.0" },
            }
          : { tools: [] };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(paddedJson({ jsonrpc: "2.0", id: msg.id, result }));
      return;
    }
    if (url.pathname === "/mcp") {
      const id = req.headers["mcp-session-id"];
      const body = req.method === "POST" ? await readJson(req) : undefined;
      let transport = typeof id === "string" ? streamable.get(id) : undefined;
      if (!transport) {
        if (req.method !== "POST") {
          res.writeHead(400).end();
          return;
        }
        const created = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            streamable.set(sid, created);
            state.opened.push(sid);
          },
          onsessionclosed: (sid) => {
            streamable.delete(sid);
            markClosed(sid);
          },
        });
        created.onclose = () => {
          if (created.sessionId) markClosed(created.sessionId);
        };
        await toolServer(state).connect(created);
        transport = created;
      }
      await transport.handleRequest(req, res, body);
      return;
    }
    if (url.pathname === "/sse" && req.method === "GET") {
      const transport = new SSEServerTransport("/messages", res);
      sse.set(transport.sessionId, transport);
      state.opened.push(transport.sessionId);
      res.on("close", () => {
        sse.delete(transport.sessionId);
        markClosed(transport.sessionId);
      });
      await toolServer(state).connect(transport);
      return;
    }
    if (url.pathname === "/messages" && req.method === "POST") {
      const transport = sse.get(url.searchParams.get("sessionId") ?? "");
      if (!transport) {
        res.writeHead(404).end();
        return;
      }
      await transport.handlePostMessage(req, res, await readJson(req));
      return;
    }
    if (url.pathname === "/sse-outra-origem" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`event: endpoint\ndata: http://outro.exemplo.test:${state.port}/messages\n\n`);
      state.opened.push("outra-origem");
      res.on("close", () => markClosed("outra-origem"));
      return;
    }
    res.writeHead(404).end();
  };

  const http = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  http.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  state.port = (http.address() as AddressInfo).port;
  state.close = async () => {
    for (const t of streamable.values()) await t.close().catch(() => {});
    for (const t of sse.values()) await t.close().catch(() => {});
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  };
  return state;
}
