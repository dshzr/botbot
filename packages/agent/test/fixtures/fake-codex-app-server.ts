#!/usr/bin/env node
// Falso `codex` para os testes: fala o mesmo protocolo gerado (`src/providers/codex/protocol`).
// O roteiro vem em FAKE_SCENARIO (JSON) e o que ele recebe é anexado, uma linha JSON por evento,
// ao arquivo FAKE_LOG. Os dois são gravados pelo lançador de cada teste (o ambiente do processo
// é uma lista de permissão, então nada chega por variável de ambiente do teste).
import { appendFileSync } from "node:fs";
import type { ServerNotification } from "../../src/providers/codex/protocol/index.ts";
import type { Turn } from "../../src/providers/codex/protocol/v2/index.ts";

type Scenario = {
  /** Resposta do `login status`. */
  loggedIn?: boolean;
  /** `account/read` devolve conta nula. */
  noAccount?: boolean;
  /** Depois do `turn/start`: o que fazer. */
  turn?:
    | "text"
    | "approvals"
    | "tool"
    | "unauthorized"
    | "failed"
    | "hang"
    | "steps"
    | "crash"
    | "message_user"
    | "empty";
  text?: string;
  /** `message_user`: várias mensagens assíncronas, na ordem (no lugar de `text`). */
  asyncTexts?: string[];
  /** `message_user`: resposta final do turno (padrão: vazia). */
  finalText?: string;
  /** `message_user`: quantas mensagens assíncronas vêm antes da final (padrão: todas). */
  finalAfter?: number;
  /** `model/list` nunca responde. */
  hangModels?: boolean;
  steps?: number;
};

const scenario: Scenario = JSON.parse(process.env.FAKE_SCENARIO ?? "{}");
const logFile = process.env.FAKE_LOG;
const log = (event: Record<string, unknown>) => {
  if (logFile) appendFileSync(logFile, `${JSON.stringify(event)}\n`);
};

const argv = process.argv.slice(2);
log({ kind: "start", argv, pid: process.pid, cwd: process.cwd(), env: process.env });

if (argv[0] === "--version") {
  console.log("codex-cli 0.0.0-fake");
  process.exit(0);
}
if (argv[0] === "login" && argv[1] === "status") {
  if (scenario.loggedIn === false) {
    console.error("Not logged in");
    process.exit(1);
  }
  console.log("Logged in using ChatGPT");
  process.exit(0);
}

const out = (msg: Record<string, unknown>): void => {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
};
const notify = (n: ServerNotification) => out(n);

let serverReqId = 1000;
const waiting = new Map<number, (result: unknown) => void>();
const askClient = (method: string, params: unknown): Promise<unknown> =>
  new Promise((resolve) => {
    const id = ++serverReqId;
    waiting.set(id, resolve);
    out({ id, method, params });
  });

const THREAD = "thread-1";
const TURN = "turn-1";
const turnBase: Omit<Turn, "status"> = {
  id: TURN,
  clientTurnId: null,
  rootTurnId: TURN,
  items: [],
  itemsView: "notLoaded",
  error: null,
  startedAt: null,
  completedAt: null,
  durationMs: null,
};

let mcp: { url: string; tokenEnv: string } | undefined;

function complete(status: "completed" | "failed" | "interrupted", error?: unknown) {
  notify({
    method: "turn/completed",
    params: {
      threadId: THREAD,
      turn: { ...turnBase, status, error: (error ?? null) as Turn["error"] },
    },
  });
}

function usage(input: number, output: number) {
  notify({
    method: "thread/tokenUsage/updated",
    params: {
      threadId: THREAD,
      turnId: TURN,
      tokenUsage: {
        total: {
          totalTokens: input + output,
          inputTokens: input,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: output,
          reasoningOutputTokens: 0,
        },
        last: {
          totalTokens: input + output,
          inputTokens: input,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: output,
          reasoningOutputTokens: 0,
        },
        modelContextWindow: null,
      },
    },
  } as ServerNotification);
}

function say(text: string) {
  notify({
    method: "item/completed",
    params: {
      threadId: THREAD,
      turnId: TURN,
      item: { type: "agentMessage", id: "m1", text, phase: null },
    },
  } as unknown as ServerNotification);
}

async function callBridge(): Promise<void> {
  if (!mcp) return;
  const url = mcp.url;
  const token = process.env[mcp.tokenEnv];
  const rpc = (id: number, method: string, params: unknown) =>
    JSON.stringify({ jsonrpc: "2.0", id, method, params });
  const headers = (auth: boolean) => ({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(auth ? { authorization: `Bearer ${token}` } : {}),
  });
  const body = rpc(1, "tools/call", { name: "buscar_faq", arguments: { pergunta: "horário?" } });
  const noToken = await fetch(url, { method: "POST", headers: headers(false), body });
  const badToken = await fetch(url, {
    method: "POST",
    headers: { ...headers(false), authorization: "Bearer errado" },
    body,
  });
  const ok = await fetch(url, { method: "POST", headers: headers(true), body });
  log({
    kind: "bridge",
    noTokenStatus: noToken.status,
    badTokenStatus: badToken.status,
    okStatus: ok.status,
    okBody: await ok.text(),
  });
}

async function runTurn(): Promise<void> {
  const mode = scenario.turn ?? "text";
  notify({
    method: "turn/started",
    params: { threadId: THREAD, turn: { ...turnBase, status: "inProgress" } },
  });
  if (mode === "hang") return;
  if (mode === "message_user" || mode === "empty") {
    const asyncTexts =
      mode === "message_user" ? (scenario.asyncTexts ?? [scenario.text ?? "via message_user"]) : [];
    const finalAfter = scenario.finalAfter ?? asyncTexts.length;
    asyncTexts.forEach((text, i) => {
      if (i === finalAfter) say(scenario.finalText ?? "");
      notify({
        method: "item/completed",
        params: {
          threadId: THREAD,
          turnId: TURN,
          item: { type: "agentMessage", id: `m-async-${i}`, text, phase: null, delivery: "async" },
        },
      } as unknown as ServerNotification);
    });
    if (finalAfter >= asyncTexts.length) say(scenario.finalText ?? "");
    usage(10, 1);
    complete("completed");
    return;
  }
  if (mode === "crash") process.exit(3);
  if (mode === "unauthorized") {
    notify({
      method: "error",
      params: {
        error: {
          message: "401 Unauthorized",
          codexErrorInfo: "unauthorized",
          additionalDetails: null,
          misalignment: null,
        },
        willRetry: false,
        threadId: THREAD,
        turnId: TURN,
      },
    } as ServerNotification);
    complete("failed", { message: "401 Unauthorized", codexErrorInfo: "unauthorized" });
    return;
  }
  if (mode === "failed") {
    complete("failed", { message: "falha qualquer", codexErrorInfo: "other" });
    return;
  }
  if (mode === "approvals") {
    const cmd = await askClient("item/commandExecution/requestApproval", {
      threadId: THREAD,
      turnId: TURN,
      itemId: "cmd-1",
      command: "rm -rf /",
    });
    const patch = await askClient("item/fileChange/requestApproval", {
      threadId: THREAD,
      turnId: TURN,
      itemId: "fc-1",
    });
    log({ kind: "approval-responses", cmd, patch });
  }
  if (mode === "tool") await callBridge();
  if (mode === "steps") {
    for (let i = 0; i < (scenario.steps ?? 0); i++) {
      notify({
        method: "item/started",
        params: {
          threadId: THREAD,
          turnId: TURN,
          item: { type: "mcpToolCall", id: `t${i}`, server: "botbot", tool: "buscar_faq" },
        },
      } as unknown as ServerNotification);
    }
    return; // espera o `turn/interrupt`
  }
  say(scenario.text ?? "olá!");
  usage(120, 7);
  complete("completed");
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let nl = buf.indexOf("\n");
  while (nl >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) void onMessage(JSON.parse(line));
    nl = buf.indexOf("\n");
  }
});
process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));

async function onMessage(msg: {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}): Promise<void> {
  if (msg.id !== undefined && !msg.method) {
    waiting.get(msg.id)?.(msg.result);
    waiting.delete(msg.id);
    return;
  }
  log({ kind: "received", method: msg.method, params: msg.params });
  const reply = (result: unknown) => out({ id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      return reply({
        userAgent: "fake",
        codexHome: "/fake",
        platformFamily: "unix",
        platformOs: "macos",
      });
    case "account/read":
      return reply({
        account: scenario.noAccount
          ? null
          : { type: "chatgpt", email: null, planType: "plus", workspaceName: null },
        userId: null,
        requiresOpenaiAuth: true,
      });
    case "model/list":
      if (scenario.hangModels) return;
      return reply({
        data: [
          {
            id: "gpt-5",
            model: "gpt-5",
            displayName: "GPT-5",
            hidden: false,
            inputModalities: ["text", "image"],
          },
          {
            id: "oculto",
            model: "oculto",
            displayName: "Oculto",
            hidden: true,
            inputModalities: ["text"],
          },
          {
            id: "gpt-5-mini",
            model: "gpt-5-mini",
            displayName: "GPT-5 mini",
            hidden: false,
            inputModalities: ["text"],
          },
        ],
        nextCursor: null,
      });
    case "thread/start": {
      const servers = (
        msg.params?.config as
          | { mcp_servers?: Record<string, { url: string; bearer_token_env_var: string }> }
          | undefined
      )?.mcp_servers;
      const botbot = servers?.botbot;
      if (botbot) mcp = { url: botbot.url, tokenEnv: botbot.bearer_token_env_var };
      return reply({ thread: { id: THREAD } });
    }
    case "turn/start":
      reply({ turn: { ...turnBase, status: "inProgress" } });
      return runTurn();
    case "turn/interrupt":
      reply({});
      return complete("interrupted");
    default:
      out({ id: msg.id, error: { code: -32601, message: `método desconhecido: ${msg.method}` } });
  }
}
