import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { AgentTool } from "../types.ts";

export type McpBridge = { url: string; token: string; close(): Promise<void> };

const MAX_BODY_BYTES = 1024 * 1024;

const asText = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value ?? null) ?? "null");

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("corpo grande demais"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function jsonRpcError(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

/** Servidor MCP novo para cada requisição (sem sessão): expõe as `AgentTool` do Botbot. */
function createToolServer(tools: AgentTool[]): Server {
  const server = new Server({ name: "botbot", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.inputSchema) as { type: "object" },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((t) => t.name === request.params.name);
    if (!tool) {
      return { content: [{ type: "text", text: "ferramenta desconhecida" }], isError: true };
    }
    try {
      // A `AgentTool` já valida a entrada, registra o passo e aplica o tempo limite.
      const out = await tool.execute(request.params.arguments ?? {});
      return { content: [{ type: "text", text: asText(out) }] };
    } catch (err) {
      const message = err instanceof Error ? err.message : "falha na ferramenta";
      return { content: [{ type: "text", text: message }], isError: true };
    }
  });
  return server;
}

/**
 * Ponte MCP por HTTP só em `127.0.0.1`, porta aleatória. Exige `Authorization: Bearer <token>`
 * (gerado por turno) em toda requisição; sem ele responde 401. Vive só durante o turno.
 */
export async function startMcpBridge(tools: AgentTool[]): Promise<McpBridge> {
  const token = randomBytes(32).toString("hex");
  const http = createServer((req, res) => {
    void (async () => {
      if (!tokenMatches(req.headers.authorization, token)) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "não autorizado" }));
        return;
      }
      if (req.method !== "POST") {
        jsonRpcError(res, 405, "método não permitido");
        return;
      }
      const server = createToolServer(tools);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      try {
        const body = await readBody(req);
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
      } catch {
        jsonRpcError(res, 400, "requisição inválida");
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", resolve);
  });
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      }),
  };
}
