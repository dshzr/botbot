import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Options, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type AgentAttemptRequest,
  type AgentAttemptResult,
  SubscriptionNotConnectedError,
} from "../types.ts";
import { buildEnv } from "./env.ts";
import { createBotbotMcpServer, MCP_TOOL_PREFIX } from "./mcp-tools.ts";
import type { QueryFn } from "./query-types.ts";

export const NOT_CONNECTED_MESSAGE = "A conta do Claude não está conectada";

const AUTH_TEXT =
  /not logged in|please run \/login|invalid api key|authentication[_ ]failed|oauth token has expired/i;

type Msg = {
  type?: string;
  subtype?: string;
  error?: string;
  is_error?: boolean;
  result?: unknown;
  errors?: unknown;
  message?: { content?: unknown };
  usage?: Record<string, unknown>;
};

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function assistantText(msg: Msg): string {
  const content = msg.message?.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: { type?: string; text?: unknown }) =>
      b?.type === "text" && typeof b.text === "string" ? b.text : "",
    )
    .join("");
}

/** Pasta de trabalho e `HOME` novos, dentro de `tmpRoot`; `dispose` apaga os dois. */
export async function makeTurnDirs(tmpRoot: string) {
  await mkdir(tmpRoot, { recursive: true });
  const base = await mkdtemp(join(tmpRoot, "botbot-claude-"));
  const cwd = join(base, "work");
  const home = join(base, "home");
  await mkdir(cwd);
  await mkdir(home);
  return { cwd, home, dispose: () => rm(base, { recursive: true, force: true }) };
}

/** Opções de isolamento comuns a todo `query` do Botbot (turno e consulta de modelos). */
export function isolatedOptions(args: {
  claudeDir: string;
  bin?: string;
  dirs: { cwd: string; home: string };
  tools: AgentAttemptRequest["tools"];
}): Options {
  const allowed = args.tools.map((t) => `${MCP_TOOL_PREFIX}${t.name}`);
  return {
    cwd: args.dirs.cwd,
    env: buildEnv(process.env, { home: args.dirs.home, claudeConfigDir: args.claudeDir }),
    ...(args.bin ? { pathToClaudeCodeExecutable: args.bin } : {}),
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    // Nenhuma ferramenta nativa (terminal, arquivos, web, subagentes, edição).
    tools: [],
    mcpServers: { botbot: createBotbotMcpServer(args.tools) },
    allowedTools: allowed,
    permissionMode: "default",
    canUseTool: async (toolName) =>
      toolName.startsWith(MCP_TOOL_PREFIX)
        ? { behavior: "allow" }
        : { behavior: "deny", message: "Ferramenta não permitida neste atendimento." },
  };
}

export async function runClaudeAttempt(
  deps: { query: QueryFn; claudeDir: string; bin?: string; tmpRoot: string },
  req: AgentAttemptRequest,
): Promise<AgentAttemptResult> {
  req.signal.throwIfAborted();
  const dirs = await makeTurnDirs(deps.tmpRoot);
  const controller = new AbortController();
  const forward = () => controller.abort(req.signal.reason);
  req.signal.addEventListener("abort", forward, { once: true });
  let q: ReturnType<QueryFn> | undefined;
  try {
    req.signal.throwIfAborted();
    const options: Options = {
      ...isolatedOptions({ claudeDir: deps.claudeDir, bin: deps.bin, dirs, tools: req.tools }),
      systemPrompt: req.instructions,
      model: req.modelId,
      maxTurns: req.maxSteps,
      ...(req.effort ? { effort: req.effort } : {}),
      abortController: controller,
    };
    q = deps.query({ prompt: userPrompt(req), options });

    let lastText = "";
    let authError = false;
    let result: Msg | undefined;
    for await (const raw of q) {
      const msg = raw as Msg;
      if (msg.type === "assistant") {
        if (msg.error === "authentication_failed") authError = true;
        const text = assistantText(msg);
        if (text) lastText = text;
      } else if (msg.type === "result") {
        result = msg;
      }
    }
    req.signal.throwIfAborted();
    if (!result) {
      if (authError) throw new SubscriptionNotConnectedError(NOT_CONNECTED_MESSAGE);
      throw new Error("o Claude terminou sem resultado");
    }
    const resultText = typeof result.result === "string" ? result.result : "";
    if (authError || (result.is_error && AUTH_TEXT.test(resultText))) {
      throw new SubscriptionNotConnectedError(NOT_CONNECTED_MESSAGE);
    }
    const usage = {
      inputTokens:
        num(result.usage?.input_tokens) +
        num(result.usage?.cache_read_input_tokens) +
        num(result.usage?.cache_creation_input_tokens),
      outputTokens: num(result.usage?.output_tokens),
    };
    if (result.subtype === "error_max_turns") {
      return { text: lastText, hitStepLimit: true, usage };
    }
    if (result.is_error || result.subtype !== "success") {
      throw new Error(`o Claude falhou (${result.subtype ?? "erro"})`);
    }
    return { text: resultText, hitStepLimit: false, usage };
  } finally {
    req.signal.removeEventListener("abort", forward);
    controller.abort();
    q?.close?.();
    await dirs.dispose();
  }
}

function userPrompt(req: AgentAttemptRequest): string | AsyncIterable<SDKUserMessage> {
  if (req.images.length === 0) return req.transcript;
  const content = [
    { type: "text" as const, text: req.transcript },
    ...req.images.map((img) => ({
      type: "image" as const,
      source: {
        type: "base64" as const,
        media_type: img.mediaType as "image/png" | "image/jpeg" | "image/gif" | "image/webp",
        data: img.data,
      },
    })),
  ];
  return (async function* () {
    yield {
      type: "user" as const,
      message: { role: "user" as const, content },
      parent_tool_use_id: null,
    };
  })();
}
