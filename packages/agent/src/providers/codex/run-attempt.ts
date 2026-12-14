import { makeTurnDirs } from "../turn-dirs.ts";
import type { AgentAttemptRequest, AgentAttemptResult } from "../types.ts";
import { SubscriptionNotConnectedError } from "../types.ts";
import { AppServerClient, type AppServerHandlers } from "./app-server-client.ts";
import { buildEnv, MCP_TOKEN_ENV } from "./env.ts";
import { type McpBridge, startMcpBridge } from "./mcp-bridge.ts";
import type { ServerNotification, ServerRequest } from "./protocol/index.ts";
import type { ThreadItem, ThreadStartParams } from "./protocol/v2/index.ts";

export const NOT_CONNECTED_MESSAGE = "A conta do ChatGPT não está conectada";
export const MCP_SERVER_NAME = "botbot";

/**
 * Por que sobram `message_user` e as `*_mcp_resource*`: o 0.177.4 não tem flag para tirá-las (testado com
 * o binário). `message_user` só traz `request_user_input`, que no modo padrão responde "unavailable" e não
 * executa nada; as de recurso MCP só leem recursos do MCP `botbot`, que não tem nenhum.
 *
 * Ferramentas nativas do Codex desligadas pelos flags de funcionalidade (`--disable <nome>`, os
 * mesmos de `codex features list`). Conferido com o binário fixado: a lista de ferramentas enviada
 * ao modelo sobra só com `message_user` (mensagem ao usuário, não executa nada) e as do MCP `botbot`.
 *  - shell_tool, unified_exec: `exec_command` e `write_stdin` (terminal).
 *  - view_image: lê imagens do disco. multi_agent: subagentes. goals: metas da conversa.
 *  - apps, plugins, hooks, memories, image_generation, browser_use, computer_use: extensões.
 */
export const DISABLED_FEATURES = [
  "shell_tool",
  "unified_exec",
  "view_image",
  "multi_agent",
  "goals",
  "apps",
  "plugins",
  "hooks",
  "memories",
  "image_generation",
  "browser_use",
  "computer_use",
] as const;

export const AUTH_TEXT = /not logged in|unauthorized|log ?in again|token (has )?expired|sign in/i;

const AUTH_ERROR_INFO = "unauthorized";

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function serverArgs(): string[] {
  return DISABLED_FEATURES.flatMap((f) => ["--disable", f]);
}

/** Configuração da conversa: só o MCP `botbot`, sem busca na web, aprovação para tudo, só leitura. */
export function threadConfig(
  bridge: Pick<McpBridge, "url">,
): NonNullable<ThreadStartParams["config"]> {
  return {
    web_search: "disabled",
    mcp_servers: {
      [MCP_SERVER_NAME]: {
        url: bridge.url,
        bearer_token_env_var: MCP_TOKEN_ENV,
        // As ferramentas do Botbot (e só elas) rodam sem perguntar; o resto cai em `untrusted`.
        default_tools_approval_mode: "approve",
      },
    },
  };
}

/** Responde pedidos do servidor: negar todo comando, alteração de arquivo e permissão extra. */
export function denyServerRequest(req: ServerRequest): unknown {
  switch (req.method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { decision: "decline" };
    case "applyPatchApproval":
    case "execCommandApproval":
      return { decision: { denied: { rejection: "Ferramenta não permitida neste atendimento." } } };
    case "item/permissions/requestApproval":
      return { permissions: {}, scope: "turn" };
    case "mcpServer/elicitation/request":
      return { action: "decline", content: null, _meta: null };
    case "item/tool/requestUserInput":
      return { answers: {} };
    case "item/tool/call":
      return {
        contentItems: [{ type: "inputText", text: "Ferramenta não permitida." }],
        success: false,
      };
    default:
      throw new Error("pedido não suportado");
  }
}

export type RunDeps = { bin: string; codexHome: string; tmpRoot: string };

export async function runCodexAttempt(
  deps: RunDeps,
  req: AgentAttemptRequest,
): Promise<AgentAttemptResult> {
  req.signal.throwIfAborted();
  const dirs = await makeTurnDirs(deps.tmpRoot, "botbot-codex-");
  let bridge: McpBridge | undefined;
  let client: AppServerClient | undefined;
  try {
    bridge = await startMcpBridge(req.tools);
    const state = {
      threadId: "",
      turnId: "",
      lastText: "",
      /** Textos que o modelo mandou ao usuário pelo canal assíncrono (`message_user`). */
      userMessages: [] as string[],
      deltas: "",
      steps: 0,
      hitStepLimit: false,
      usage: { inputTokens: 0, outputTokens: 0 },
      authError: false,
      error: "",
    };
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // Interrompe o turno assim que o id dele é conhecido (a notificação pode chegar antes da resposta).
    let wantInterrupt = false;
    let interruptSent = false;
    const interrupt = () => {
      wantInterrupt = true;
      if (!state.turnId || interruptSent) return;
      interruptSent = true;
      client
        ?.request("turn/interrupt", { threadId: state.threadId, turnId: state.turnId })
        .catch(() => {});
    };

    const handlers: AppServerHandlers = {
      onServerRequest: (r) => denyServerRequest(r),
      onNotification(n: ServerNotification) {
        switch (n.method) {
          case "turn/started":
            state.turnId = n.params.turn.id;
            if (wantInterrupt) interrupt();
            break;
          case "item/agentMessage/delta":
            state.deltas += n.params.delta;
            break;
          case "item/started":
            if (n.params.item.type === "mcpToolCall" && ++state.steps > req.maxSteps) {
              state.hitStepLimit = true;
              interrupt();
            }
            break;
          case "item/completed":
            collectItem(n.params.item);
            break;
          case "thread/tokenUsage/updated":
            state.usage = {
              inputTokens: num(n.params.tokenUsage.total.inputTokens),
              outputTokens: num(n.params.tokenUsage.total.outputTokens),
            };
            break;
          case "error":
            if (!n.params.willRetry) recordError(n.params.error);
            break;
          case "turn/completed":
            if (n.params.turn.status === "failed" && n.params.turn.error) {
              recordError(n.params.turn.error);
            }
            finish();
            break;
        }
      },
    };

    function collectItem(item: ThreadItem): void {
      if (item.type !== "agentMessage" || !item.text) return;
      // `delivery: "async"` marca o que o modelo enviou ao usuário pela ferramenta `message_user`
      // (protocol/v2/AgentMessageDelivery.ts); o resto é a resposta final do turno.
      if (item.delivery === "async") state.userMessages.push(item.text);
      else state.lastText = item.text;
    }
    function recordError(e: { message: string; codexErrorInfo: unknown }): void {
      if (e.codexErrorInfo === AUTH_ERROR_INFO || AUTH_TEXT.test(e.message)) state.authError = true;
      state.error = e.message;
    }

    client = new AppServerClient({
      bin: deps.bin,
      args: serverArgs(),
      env: buildEnv(process.env, { home: dirs.home, codexHome: deps.codexHome }, bridge.token),
      cwd: dirs.cwd,
      handlers,
    });
    const abort = () => interrupt();
    req.signal.addEventListener("abort", abort, { once: true });
    const exited = client.exit.then(() => {
      throw new Error("o processo do Codex encerrou antes de terminar o turno");
    });
    const aborted = new Promise<never>((_, reject) => {
      const fail = () => reject(req.signal.reason ?? new Error("cancelado"));
      if (req.signal.aborted) fail();
      else req.signal.addEventListener("abort", fail, { once: true });
    });
    try {
      await Promise.race([drive(), exited, aborted]);
    } finally {
      req.signal.removeEventListener("abort", abort);
    }

    async function drive(): Promise<void> {
      const c = client as AppServerClient;
      await c.request("initialize", {
        clientInfo: { name: "botbot", title: null, version: "1.0.0" },
        capabilities: { experimentalApi: false, requestAttestation: false },
      });
      c.notify({ method: "initialized" });
      const account = await c.request("account/read", { refreshToken: false });
      if (!account.account) throw new SubscriptionNotConnectedError(NOT_CONNECTED_MESSAGE);
      const thread = await c.request("thread/start", {
        model: req.modelId,
        cwd: dirs.cwd,
        // O mais restrito que o enum `AskForApproval` gerado permite (`never` executaria sem perguntar):
        // todo comando fora do conjunto confiável chega ao Botbot como pedido e é negado.
        approvalPolicy: "untrusted",
        sandbox: "read-only",
        baseInstructions: req.instructions,
        ephemeral: true,
        config: threadConfig(bridge as McpBridge),
      });
      state.threadId = thread.thread.id;
      const started = await c.request("turn/start", {
        threadId: state.threadId,
        input: [
          { type: "text", text: req.transcript, text_elements: [] },
          ...req.images.map((img) => ({
            type: "image" as const,
            url: `data:${img.mediaType};base64,${img.data}`,
          })),
        ],
        ...(req.effort ? { effort: req.effort } : {}),
      });
      state.turnId = started.turn.id;
      if (wantInterrupt || req.signal.aborted) interrupt();
      await done;
    }

    // Resposta vazia: vale o que o modelo mandou por `message_user`. Se não houver, devolve "" e o
    // `runTurn` transforma resposta vazia em transferência (como no caminho do AI SDK).
    const replyText = () => state.lastText || state.userMessages.join("\n\n") || state.deltas;
    req.signal.throwIfAborted();
    if (state.authError) throw new SubscriptionNotConnectedError(NOT_CONNECTED_MESSAGE);
    if (state.hitStepLimit) {
      return { text: replyText(), hitStepLimit: true, usage: state.usage };
    }
    if (state.error) throw new Error(`o ChatGPT falhou: ${state.error}`);
    return { text: replyText(), hitStepLimit: false, usage: state.usage };
  } finally {
    await client?.close();
    await bridge?.close();
    await dirs.dispose();
  }
}
