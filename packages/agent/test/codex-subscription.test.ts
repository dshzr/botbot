import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type AgentAttemptRequest,
  type AgentTool,
  createProvider,
  SubscriptionNotConnectedError,
} from "../src/index.ts";
import { bundledCodexBin } from "../src/providers/codex/bin.ts";
import { codexCli } from "../src/providers/codex/cli.ts";
import { chatgptSubscriptionProvider } from "../src/providers/codex/index.ts";
import { startMcpBridge } from "../src/providers/codex/mcp-bridge.ts";

const WORKSPACE = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-app-server.ts", import.meta.url));

const root = mkdtempSync(join(tmpdir(), "botbot-codex-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const tmpRoot = join(root, "tmp");
const codexDir = join(root, "cfg", "codex");
let seq = 0;
beforeEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
  mkdirSync(tmpRoot, { recursive: true });
  mkdirSync(codexDir, { recursive: true });
});

// biome-ignore lint/suspicious/noExplicitAny: eventos do registro do falso, lidos de forma solta
type Event = Record<string, any>;

/** Lançador executável que roda o app-server falso com um roteiro e um arquivo de registro. */
function fake(scenario: Record<string, unknown> = {}) {
  const id = ++seq;
  const logFile = join(root, `log-${id}.jsonl`);
  const bin = join(root, `codex-${id}`);
  writeFileSync(logFile, "");
  writeFileSync(
    bin,
    `#!/bin/sh\nFAKE_SCENARIO='${JSON.stringify(scenario)}' FAKE_LOG='${logFile}' exec '${process.execPath}' '${FAKE}' "$@"\n`,
  );
  chmodSync(bin, 0o755);
  const events = (): Event[] =>
    readFileSync(logFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const received = (method: string) =>
    events().filter((e) => e.kind === "received" && e.method === method);
  return { bin, events, received };
}

const buscarFaq: AgentTool & { calls: unknown[] } = {
  name: "buscar_faq",
  description: "Busca no FAQ",
  inputSchema: z.object({ pergunta: z.string() }),
  calls: [],
  async execute(input) {
    this.calls.push(input);
    return { achou: true };
  },
};

function request(over: Partial<AgentAttemptRequest> = {}): AgentAttemptRequest {
  return {
    modelId: "gpt-5",
    instructions: "Você é o atendente.",
    transcript: "<conversa>oi</conversa>",
    images: [],
    tools: [buscarFaq],
    effort: null,
    maxOutputTokens: 1000,
    maxSteps: 6,
    signal: new AbortController().signal,
    ...over,
  };
}

const provider = (bin: string) =>
  chatgptSubscriptionProvider({ dirs: { codex: codexDir }, bin, tmpRoot });

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("tempo esgotado esperando condição");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const serverPid = (f: ReturnType<typeof fake>) =>
  f.events().find((e) => e.kind === "start" && e.argv[0] === "app-server")?.pid as number;
const bridgeUrl = (f: ReturnType<typeof fake>) =>
  f.received("thread/start")[0]?.params.config.mcp_servers.botbot.url as string;

describe("assinatura do ChatGPT: turno", () => {
  it("abre a conversa só leitura, pedindo aprovação, com as instruções do Botbot e o MCP", async () => {
    const f = fake({ text: "resposta" });
    const result = await provider(f.bin).runAttempt(
      request({
        effort: "low",
        images: [{ data: "QUJD", mediaType: "image/png" }],
      }),
    );
    expect(result).toEqual({
      text: "resposta",
      hitStepLimit: false,
      usage: { inputTokens: 120, outputTokens: 7 },
    });

    const thread = f.received("thread/start")[0]?.params;
    expect(thread.sandbox).toBe("read-only");
    expect(thread.approvalPolicy).toBe("untrusted");
    expect(thread.baseInstructions).toBe("Você é o atendente.");
    expect(thread.model).toBe("gpt-5");
    expect(thread.cwd.startsWith(tmpRoot)).toBe(true);
    expect(thread.config.web_search).toBe("disabled");
    const botbot = thread.config.mcp_servers.botbot;
    expect(botbot.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    expect(botbot.bearer_token_env_var).toBe("BOTBOT_MCP_TOKEN");
    expect(botbot.default_tools_approval_mode).toBe("approve");
    expect(Object.keys(thread.config.mcp_servers)).toEqual(["botbot"]);

    const turn = f.received("turn/start")[0]?.params;
    expect(turn.effort).toBe("low");
    expect(turn.input).toEqual([
      { type: "text", text: "<conversa>oi</conversa>", text_elements: [] },
      { type: "image", url: "data:image/png;base64,QUJD" },
    ]);
  });

  it("desliga as ferramentas nativas pelos flags de funcionalidade", async () => {
    const f = fake();
    await provider(f.bin).runAttempt(request());
    const argv = f.events().find((e) => e.kind === "start")?.argv as string[];
    expect(argv[0]).toBe("app-server");
    const disabled = argv.flatMap((a, i) => (argv[i - 1] === "--disable" ? [a] : []));
    for (const feature of ["shell_tool", "unified_exec", "view_image", "multi_agent"]) {
      expect(disabled).toContain(feature);
    }
  });

  it("nega pedido de aprovação de comando e de alteração de arquivo", async () => {
    const f = fake({ turn: "approvals" });
    await provider(f.bin).runAttempt(request());
    const answers = f.events().find((e) => e.kind === "approval-responses");
    expect(answers?.cmd).toEqual({ decision: "decline" });
    expect(answers?.patch).toEqual({ decision: "decline" });
  });

  it("a ponte executa a ferramenta com o token certo e responde 401 sem ele", async () => {
    buscarFaq.calls.length = 0;
    const f = fake({ turn: "tool" });
    await provider(f.bin).runAttempt(request());
    const bridge = f.events().find((e) => e.kind === "bridge");
    expect(bridge?.noTokenStatus).toBe(401);
    expect(bridge?.badTokenStatus).toBe(401);
    expect(bridge?.okStatus).toBe(200);
    expect(bridge?.okBody).toContain("achou");
    expect(buscarFaq.calls).toEqual([{ pergunta: "horário?" }]);
  });

  it("não repassa OPENAI_API_KEY nem outras variáveis do servidor", async () => {
    process.env.OPENAI_API_KEY = "x";
    process.env.ANTHROPIC_API_KEY = "y";
    process.env.DATABASE_URL = "postgres://segredo";
    try {
      const f = fake();
      await provider(f.bin).runAttempt(request());
      const env = f.events().find((e) => e.kind === "start" && e.argv[0] === "app-server")?.env;
      // O lançador `sh` do teste acrescenta as suas próprias variáveis (FAKE_*, PWD, SHLVL...).
      const own = Object.keys(env).filter((k) => !/^(FAKE_|PWD$|SHLVL$|_$|__CF_)/.test(k));
      expect(own.sort()).toEqual(["BOTBOT_MCP_TOKEN", "CODEX_HOME", "HOME", "PATH"]);
      expect(env.CODEX_HOME).toBe(codexDir);
      expect(env.HOME.startsWith(tmpRoot)).toBe(true);
      expect(JSON.stringify(env)).not.toContain("segredo");
    } finally {
      for (const k of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "DATABASE_URL"])
        delete process.env[k];
    }
  });

  it("junta o limite de passos: passa de maxSteps e interrompe", async () => {
    const f = fake({ turn: "steps", steps: 3 });
    const result = await provider(f.bin).runAttempt(request({ maxSteps: 2 }));
    expect(result.hitStepLimit).toBe(true);
    expect(f.received("turn/interrupt")).toHaveLength(1);
  });
});

describe("assinatura do ChatGPT: autenticação", () => {
  it("conta ausente no app-server vira SubscriptionNotConnectedError", async () => {
    const f = fake({ noAccount: true });
    const err = await provider(f.bin)
      .runAttempt(request())
      .catch((e) => e);
    expect(err).toBeInstanceOf(SubscriptionNotConnectedError);
    expect(err.message).toBe("A conta do ChatGPT não está conectada");
    expect(f.received("thread/start")).toHaveLength(0);
  });

  it("erro de não autorizado no meio do turno vira SubscriptionNotConnectedError", async () => {
    const f = fake({ turn: "unauthorized" });
    const err = await provider(f.bin)
      .runAttempt(request())
      .catch((e) => e);
    expect(err).toBeInstanceOf(SubscriptionNotConnectedError);
  });

  it("sem texto final, usa o que o modelo mandou por message_user", async () => {
    const f = fake({ turn: "message_user", text: "resposta pelo message_user" });
    const result = await provider(f.bin).runAttempt(request());
    expect(result.text).toBe("resposta pelo message_user");
  });

  it("várias mensagens por message_user são unidas por linha em branco, na ordem", async () => {
    const f = fake({ turn: "message_user", asyncTexts: ["primeira parte", "segunda parte"] });
    const result = await provider(f.bin).runAttempt(request());
    expect(result.text).toBe("primeira parte\n\nsegunda parte");
  });

  it("a resposta final tem precedência sobre as mensagens por message_user", async () => {
    // A final chega no meio: uma mensagem assíncrona depois dela não pode substituí-la.
    const f = fake({
      turn: "message_user",
      asyncTexts: ["antes da final", "depois da final"],
      finalText: "resposta final",
      finalAfter: 1,
    });
    const result = await provider(f.bin).runAttempt(request());
    expect(result.text).toBe("resposta final");
  });

  it("sem texto nenhum devolve vazio (o runTurn transforma em transferência)", async () => {
    const f = fake({ turn: "empty" });
    const result = await provider(f.bin).runAttempt(request());
    expect(result.text).toBe("");
  });

  it("outro erro do turno é um erro comum", async () => {
    const f = fake({ turn: "failed" });
    const err = await provider(f.bin)
      .runAttempt(request())
      .catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SubscriptionNotConnectedError);
    expect(err.message).toContain("falha qualquer");
  });
});

describe("assinatura do ChatGPT: limpeza", () => {
  async function expectCleanedUp(f: ReturnType<typeof fake>) {
    const pid = serverPid(f);
    expect(alive(pid)).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);
    const url = bridgeUrl(f);
    if (url) await expect(fetch(url, { method: "POST" })).rejects.toThrow();
  }

  it("depois do turno ok", async () => {
    const f = fake();
    await provider(f.bin).runAttempt(request());
    await expectCleanedUp(f);
  });

  it("depois do turno com erro", async () => {
    const f = fake({ turn: "failed" });
    await provider(f.bin)
      .runAttempt(request())
      .catch(() => {});
    await expectCleanedUp(f);
  });

  it("depois que o processo cai no meio do turno", async () => {
    const f = fake({ turn: "crash" });
    await expect(provider(f.bin).runAttempt(request())).rejects.toThrow();
    await expectCleanedUp(f);
  });

  it("depois do cancelamento (interrompe e encerra)", async () => {
    const f = fake({ turn: "hang" });
    const ctrl = new AbortController();
    const run = provider(f.bin).runAttempt(request({ signal: ctrl.signal }));
    const settled = run.catch((e) => e);
    await until(() => f.received("turn/start").length > 0);
    ctrl.abort(new Error("cancelado"));
    expect(await settled).toBeInstanceOf(Error);
    expect(f.received("turn/interrupt")).toHaveLength(1);
    await expectCleanedUp(f);
  });

  it("já cancelado antes de começar: nada é iniciado", async () => {
    const f = fake();
    const ctrl = new AbortController();
    ctrl.abort(new Error("cancelado"));
    await expect(provider(f.bin).runAttempt(request({ signal: ctrl.signal }))).rejects.toThrow();
    expect(f.events()).toHaveLength(0);
    expect(readdirSync(tmpRoot)).toEqual([]);
  });
});

describe("assinatura do ChatGPT: modelos e conexão", () => {
  it("lista os modelos pelo app-server (sem os ocultos) e limpa o processo", async () => {
    const f = fake();
    const models = await provider(f.bin).listModels();
    expect(models.map((m) => m.id)).toEqual(["gpt-5", "gpt-5-mini"]);
    expect(models[0]).toMatchObject({ label: "GPT-5", vision: true, tools: true });
    expect(models[1]?.vision).toBe(false);
    expect(alive(serverPid(f))).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it("listModels respeita o limite de tempo: mata o processo e limpa", async () => {
    const f = fake({ hangModels: true });
    const p = chatgptSubscriptionProvider({
      dirs: { codex: codexDir },
      bin: f.bin,
      tmpRoot,
      listModelsTimeoutMs: 300,
    });
    await expect(p.listModels()).rejects.toThrow(/tempo esgotado/);
    expect(alive(serverPid(f))).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it("listar modelos sem conta lança SubscriptionNotConnectedError", async () => {
    const f = fake({ noAccount: true });
    await expect(provider(f.bin).listModels()).rejects.toBeInstanceOf(
      SubscriptionNotConnectedError,
    );
  });

  it("testConnection usa o status de login com CODEX_HOME isolado", async () => {
    const f = fake({ loggedIn: true });
    expect(await provider(f.bin).testConnection()).toEqual({ ok: true });
    const start = f.events().find((e) => e.kind === "start");
    expect(start?.argv).toEqual(["login", "status"]);
    expect(start?.env.CODEX_HOME).toBe(codexDir);
    expect(start?.env.OPENAI_API_KEY).toBeUndefined();
    const off = fake({ loggedIn: false });
    expect(await provider(off.bin).testConnection()).toEqual({
      ok: false,
      error: "A conta do ChatGPT não está conectada",
    });
  });

  it("a CLI cria o tmpRoot que ainda não existe", async () => {
    const f = fake();
    const missing = join(root, "nao-existe", "tmp");
    rmSync(join(root, "nao-existe"), { recursive: true, force: true });
    expect(await codexCli({ bin: f.bin, codexHome: codexDir, tmpRoot: missing }).version()).toBe(
      "codex-cli 0.0.0-fake",
    );
    expect(readdirSync(missing)).toEqual([]);
  });

  it("a CLI informa a versão", async () => {
    const f = fake();
    expect(await codexCli({ bin: f.bin, codexHome: codexDir, tmpRoot }).version()).toBe(
      "codex-cli 0.0.0-fake",
    );
  });

  it("o registro passa codexBin e a pasta de credenciais do workspace", async () => {
    const f = fake({ loggedIn: true });
    const p = createProvider(
      {
        id: "p",
        workspaceId: WORKSPACE,
        kind: "chatgpt_subscription",
        baseUrl: null,
        secret: null,
      },
      { nodeEnv: "test", dataDir: join(root, "data"), codexBin: f.bin },
    );
    expect(p.type).toBe("agent");
    if (p.type === "agent") expect(await p.testConnection()).toEqual({ ok: true });
    const start = f.events().find((e) => e.kind === "start");
    expect(start?.env.CODEX_HOME).toBe(join(root, "data", "subscriptions", WORKSPACE, "codex"));
  });
});

describe("binário fixado", () => {
  it("o codex nativo do @openai/codex existe e informa a versão fixada", async () => {
    expect(existsSync(bundledCodexBin())).toBe(true);
    const version = await codexCli({ codexHome: codexDir, tmpRoot }).version();
    expect(version).toBe("codex-cli 0.177.4");
  });
});

describe("ponte MCP", () => {
  it("lista e chama ferramentas com o token, e fecha o servidor", async () => {
    buscarFaq.calls.length = 0;
    const bridge = await startMcpBridge([buscarFaq]);
    expect(bridge.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    const client = new Client({ name: "teste", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(bridge.url), {
        requestInit: { headers: { authorization: `Bearer ${bridge.token}` } },
      }),
    );
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual(["buscar_faq"]);
    expect(listed.tools[0]?.inputSchema).toMatchObject({
      properties: { pergunta: { type: "string" } },
    });
    const called = await client.callTool({ name: "buscar_faq", arguments: { pergunta: "x" } });
    expect(called.isError).toBeFalsy();
    expect(buscarFaq.calls).toEqual([{ pergunta: "x" }]);
    await client.close();

    const semToken = await fetch(bridge.url, { method: "POST", body: "{}" });
    expect(semToken.status).toBe(401);
    await bridge.close();
    await expect(fetch(bridge.url, { method: "POST" })).rejects.toThrow();
  });

  it("erro da ferramenta volta como erro do MCP, não derruba a ponte", async () => {
    const bridge = await startMcpBridge([
      {
        ...buscarFaq,
        execute: async () => {
          throw new Error("deu ruim");
        },
      },
    ]);
    try {
      const client = new Client({ name: "teste", version: "1" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(bridge.url), {
          requestInit: { headers: { authorization: `Bearer ${bridge.token}` } },
        }),
      );
      const res = await client.callTool({ name: "buscar_faq", arguments: { pergunta: "x" } });
      expect(res.isError).toBe(true);
      await client.close();
    } finally {
      await bridge.close();
    }
  });
});
