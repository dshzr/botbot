import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { z } from "zod";
import type { AgentTool } from "../types.ts";

export const MCP_SERVER_NAME = "botbot";
export const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

type Shape = Parameters<typeof tool>[2];

function shapeOf(schema: z.ZodTypeAny): Shape {
  const shape = (schema as { shape?: unknown }).shape;
  if (!shape || typeof shape !== "object") {
    throw new Error("o esquema de entrada da ferramenta precisa ser um objeto");
  }
  return shape as Shape;
}

const asText = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value ?? null) ?? "null");

/**
 * Servidor MCP em processo com as ferramentas do Botbot. Cada chamada executa a `AgentTool`
 * (que já valida, registra o passo e aplica o tempo limite); falha vira erro do MCP.
 */
export function createBotbotMcpServer(tools: AgentTool[]) {
  return createSdkMcpServer({
    name: MCP_SERVER_NAME,
    tools: tools.map((t) =>
      tool(t.name, t.description, shapeOf(t.inputSchema), async (args) => {
        try {
          return { content: [{ type: "text", text: asText(await t.execute(args)) }] };
        } catch (err) {
          const message = err instanceof Error ? err.message : "falha na ferramenta";
          return { content: [{ type: "text", text: message }], isError: true };
        }
      }),
    ),
  });
}
