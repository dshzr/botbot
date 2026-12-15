import {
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
import { defaultAttendantConfig } from "@botbot/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type AgentAttemptRequest,
  type AgentProvider,
  type AgentTool,
  type ChatMessage,
  runTurn,
  SubscriptionNotConnectedError,
} from "../src/index.ts";
import { claudeCli } from "../src/providers/claude-subscription/cli.ts";
import { buildEnv } from "../src/providers/claude-subscription/env.ts";
import {
  type ClaudeCli,
  claudeSubscriptionProvider,
  type QueryFn,
} from "../src/providers/claude-subscription/index.ts";

/** Prazo do `listModels` no teste do CLI que trava (folga para subir o processo sob carga). */
const LIST_MODELS_TEST_TIMEOUT_MS = 5_000;

const root = mkdtempSync(join(tmpdir(), "botbot-claude-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const tmpRoot = join(root, "tmp");
const claudeDir = join(root, "cfg", "claude");
beforeEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
  mkdirSync(tmpRoot, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });
});

type Params = Parameters<QueryFn>[0];
type Msg = Record<string, unknown>;

const okResult = (over: Msg = {}): Msg => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "olá!",
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 100,
    cache_creation_input_tokens: 20,
  },
  ...over,
});

function fakeQuery(
  script: (p: Params) => AsyncIterable<Msg> | Msg[],
  seen: Params[] = [],
): QueryFn {
  return ((p: Params) => {
    seen.push(p);
    const out = script(p);
    const gen = (async function* () {
      for await (const m of out) yield m;
    })();
    return Object.assign(gen, { close() {}, supportedModels: async () => [] });
  }) as unknown as QueryFn;
}

const cli: ClaudeCli = {
  authStatus: async () => ({ loggedIn: true, account: "a@b.c" }),
  version: async () => "2.1.347 (Claude Code)",
};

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

const req = (over: Partial<AgentAttemptRequest> = {}): AgentAttemptRequest => ({
  modelId: "sonnet",
  instructions: "Você é a Ana.",
  transcript: "[contato] oi",
  images: [],
  tools: [buscarFaq],
  effort: "medium",
  maxOutputTokens: 1000,
  maxSteps: 6,
  signal: new AbortController().signal,
  ...over,
});

const provider = (query: QueryFn, extra: { bin?: string } = {}): AgentProvider =>
  claudeSubscriptionProvider({ dirs: { claude: claudeDir }, query, cli, tmpRoot, ...extra });

describe("opções do query", () => {
  it("isola o agente: sem ferramentas nativas, sem configuração, só o servidor botbot", async () => {
    const seen: Params[] = [];
    const r = await provider(fakeQuery(() => [okResult()], seen)).runAttempt(
      req({ images: [{ data: "QUJD", mediaType: "image/png" }] }),
    );
    expect(r).toEqual({
      text: "olá!",
      hitStepLimit: false,
      usage: { inputTokens: 130, outputTokens: 5 },
    });
    const o = seen[0]?.options;
    expect(o?.systemPrompt).toBe("Você é a Ana.");
    expect(o?.model).toBe("sonnet");
    expect(o?.settingSources).toEqual([]);
    expect(o?.tools).toEqual([]);
    expect(o?.maxTurns).toBe(6);
    expect(o?.effort).toBe("medium");
    expect(o?.persistSession).toBe(false);
    expect(o?.strictMcpConfig).toBe(true);
    expect(o?.allowedTools).toEqual(["mcp__botbot__buscar_faq"]);
    expect(Object.keys(o?.mcpServers ?? {})).toEqual(["botbot"]);
    expect(o?.pathToClaudeCodeExecutable).toBeUndefined();
    // a mensagem do usuário leva o transcript e a imagem
    const prompt = seen[0]?.prompt;
    expect(typeof prompt).not.toBe("string");
    const first = (await (prompt as AsyncIterable<{ message: { content: unknown } }>)
      [Symbol.asyncIterator]()
      .next()) as { value: { message: { content: unknown } } };
    expect(first.value.message.content).toEqual([
      { type: "text", text: "[contato] oi" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } },
    ]);
  });

  it("aponta o executável quando bin é informado e omite esforço nulo", async () => {
    const seen: Params[] = [];
    await provider(
      fakeQuery(() => [okResult()], seen),
      { bin: "/x/claude" },
    ).runAttempt(req({ effort: null }));
    expect(seen[0]?.options?.pathToClaudeCodeExecutable).toBe("/x/claude");
    expect(seen[0]?.options?.effort).toBeUndefined();
  });

  it("nega tudo que não for mcp__botbot__*", async () => {
    const seen: Params[] = [];
    await provider(fakeQuery(() => [okResult()], seen)).runAttempt(req());
    const can = seen[0]?.options?.canUseTool;
    expect(can).toBeTypeOf("function");
    const opts = { signal: new AbortController().signal, toolUseID: "t", requestId: "r" };
    for (const name of ["Bash", "Read", "WebFetch", "Task", "mcp__outro__x"]) {
      const d = await can?.(name, {}, opts);
      expect(d?.behavior, name).toBe("deny");
    }
    const ok = await can?.("mcp__botbot__buscar_faq", { pergunta: "x" }, opts);
    expect(ok).toMatchObject({ behavior: "allow" });
    // e não deixa nenhum modo que dispense a permissão
    expect(seen[0]?.options?.permissionMode).toBe("default");
  });

  it("cwd novo dentro de tmpRoot e env restrito, sem chave de API", async () => {
    process.env.ANTHROPIC_API_KEY = "x";
    process.env.OPENAI_API_KEY = "y";
    try {
      const seen: Params[] = [];
      let cwdDuring = false;
      await provider(
        fakeQuery((p) => {
          cwdDuring = existsSync(p.options?.cwd ?? "");
          return [okResult()];
        }, seen),
      ).runAttempt(req());
      const o = seen[0]?.options;
      expect(cwdDuring).toBe(true);
      expect(o?.cwd?.startsWith(`${tmpRoot}/`)).toBe(true);
      const env = o?.env as Record<string, string>;
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(Object.keys(env).sort()).toEqual(
        [
          "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
          "CLAUDE_CONFIG_DIR",
          "DISABLE_AUTOUPDATER",
          "HOME",
          "PATH",
        ].sort(),
      );
      expect(env.CLAUDE_CONFIG_DIR).toBe(claudeDir);
      expect(env.HOME?.startsWith(`${tmpRoot}/`)).toBe(true);
      expect(env.HOME).not.toBe(o?.cwd);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.OPENAI_API_KEY;
    }
  });
});

describe("buildEnv", () => {
  it("só copia a lista de permissão", () => {
    const env = buildEnv(
      {
        PATH: "/usr/bin",
        HOME: "/home/real",
        ANTHROPIC_API_KEY: "k",
        ANTHROPIC_AUTH_TOKEN: "t",
        OPENAI_API_KEY: "o",
        DATABASE_URL: "postgres://x",
        CLAUDE_CONFIG_DIR: "/real",
      },
      { home: "/vazio", claudeConfigDir: "/cred" },
    );
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/vazio",
      CLAUDE_CONFIG_DIR: "/cred",
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
  });

  it("usa um PATH mínimo quando o processo não tem", () => {
    expect(buildEnv({}, { home: "/h", claudeConfigDir: "/c" }).PATH).toBeTypeOf("string");
  });
});

describe("pasta temporária do turno", () => {
  const leftovers = () => readdirSync(tmpRoot);

  it("é apagada depois de um turno ok", async () => {
    await provider(fakeQuery(() => [okResult()])).runAttempt(req());
    expect(leftovers()).toEqual([]);
  });

  it("é apagada depois de um turno com erro", async () => {
    const q = fakeQuery(async function* () {
      yield { type: "assistant" };
      throw new Error("quebrou");
    });
    await expect(provider(q).runAttempt(req())).rejects.toThrow("quebrou");
    expect(leftovers()).toEqual([]);
  });

  it("é apagada depois de um turno cancelado", async () => {
    const ac = new AbortController();
    let aborted = false;
    const q = fakeQuery(async function* (p) {
      p.options?.abortController?.signal.addEventListener("abort", () => {
        aborted = true;
      });
      ac.abort(new Error("cancelado"));
      await new Promise((r) => setTimeout(r, 20));
      if (p.options?.abortController?.signal.aborted) throw new Error("abortado");
      yield okResult();
    });
    await expect(provider(q).runAttempt(req({ signal: ac.signal }))).rejects.toThrow();
    expect(aborted).toBe(true);
    expect(leftovers()).toEqual([]);
  });

  it("um sinal já cancelado nem chama o query", async () => {
    const seen: Params[] = [];
    const ac = new AbortController();
    ac.abort(new Error("cancelado"));
    await expect(
      provider(fakeQuery(() => [okResult()], seen)).runAttempt(req({ signal: ac.signal })),
    ).rejects.toThrow();
    expect(seen).toHaveLength(0);
    expect(leftovers()).toEqual([]);
  });
});

describe("resultados", () => {
  it("limite de turnos marca hitStepLimit e usa o último texto do assistente", async () => {
    const q = fakeQuery(() => [
      { type: "assistant", message: { content: [{ type: "text", text: "parcial" }] } },
      okResult({ subtype: "error_max_turns", is_error: true, result: undefined }),
    ]);
    const r = await provider(q).runAttempt(req());
    expect(r.hitStepLimit).toBe(true);
    expect(r.text).toBe("parcial");
  });

  it("erro de autenticação do assistente vira SubscriptionNotConnectedError", async () => {
    const q = fakeQuery(() => [
      { type: "assistant", error: "authentication_failed", message: { content: [] } },
      okResult({ is_error: true, result: "Invalid API key · Please run /login" }),
    ]);
    const err = await provider(q)
      .runAttempt(req())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubscriptionNotConnectedError);
    expect((err as Error).message).toBe("A conta do Claude não está conectada");
  });

  it("resultado de erro com texto de login também", async () => {
    const q = fakeQuery(() => [
      okResult({ is_error: true, result: "Not logged in · Please run /login" }),
    ]);
    await expect(provider(q).runAttempt(req())).rejects.toBeInstanceOf(
      SubscriptionNotConnectedError,
    );
  });

  it("outro erro do resultado é um erro comum", async () => {
    const q = fakeQuery(() => [
      okResult({
        subtype: "error_during_execution",
        is_error: true,
        result: undefined,
        errors: ["boom"],
      }),
    ]);
    const err = await provider(q)
      .runAttempt(req())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SubscriptionNotConnectedError);
  });

  it("sem mensagem de resultado é erro", async () => {
    await expect(provider(fakeQuery(() => [])).runAttempt(req())).rejects.toThrow();
  });
});

describe("ferramentas pelo MCP", () => {
  async function connect(p: Params) {
    const server = p.options?.mcpServers?.botbot as {
      type: string;
      name: string;
      instance: { connect(t: unknown): Promise<void> };
    };
    expect(server.type).toBe("sdk");
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(b);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(a);
    return client;
  }

  it("executa a AgentTool e devolve o resultado como texto", async () => {
    buscarFaq.calls.length = 0;
    let listed: string[] = [];
    let out: unknown;
    const q = fakeQuery(async function* (p) {
      const client = await connect(p);
      listed = (await client.listTools()).tools.map((t) => t.name);
      out = await client.callTool({ name: "buscar_faq", arguments: { pergunta: "horário" } });
      await client.close();
      yield okResult();
    });
    await provider(q).runAttempt(req());
    expect(listed).toEqual(["buscar_faq"]);
    expect(buscarFaq.calls).toEqual([{ pergunta: "horário" }]);
    expect(out).toMatchObject({ content: [{ type: "text", text: '{"achou":true}' }] });
  });

  it("falha da ferramenta volta como erro do MCP, sem derrubar o turno", async () => {
    const boom: AgentTool = {
      ...buscarFaq,
      execute: async () => {
        throw new Error("x");
      },
    };
    let out: unknown;
    const q = fakeQuery(async function* (p) {
      const client = await connect(p);
      out = await client.callTool({ name: "buscar_faq", arguments: { pergunta: "a" } });
      yield okResult();
    });
    await provider(q).runAttempt(req({ tools: [boom] }));
    expect(out).toMatchObject({ isError: true });
  });

  it("o passo aparece no TurnResult via runTurn", async () => {
    const q = fakeQuery(async function* (p) {
      const client = await connect(p);
      await client.callTool({ name: "buscar_faq", arguments: { pergunta: "preço" } });
      await client.close();
      yield okResult();
    });
    const config = defaultAttendantConfig("Ana");
    config.model.model = "sonnet";
    const at = new Date("2026-01-01T00:00:00Z");
    const msg: ChatMessage = { role: "contact", text: "oi", at };
    const faqCalls: unknown[] = [];
    const r = await runTurn({
      config,
      attendantName: "Ana",
      provider: provider(q),
      fallbackProvider: null,
      history: [],
      incoming: [msg],
      extraContext: [],
      tools: {
        buscar_faq: {
          description: "Busca",
          inputSchema: z.object({ pergunta: z.string() }),
          execute: async (i) => {
            faqCalls.push(i);
            return { achou: true };
          },
        },
      },
      contextTokenBudget: 24_000,
      sleep: async () => {},
    });
    expect(r.status).toBe("ok");
    expect(faqCalls).toEqual([{ pergunta: "preço" }]);
    expect(r.steps.map((s) => s.name)).toEqual(["buscar_faq"]);
    expect(r.replyText).toBe("olá!");
  });
});

describe("listModels e testConnection", () => {
  it("lista os modelos informados pelo SDK e fecha o query", async () => {
    let closed = false;
    const q = (() =>
      Object.assign((async function* () {})(), {
        supportedModels: async () => [
          { value: "sonnet", displayName: "Sonnet", description: "d" },
          { value: "opus", displayName: "Opus", description: "d" },
        ],
        close() {
          closed = true;
        },
      })) as unknown as QueryFn;
    const models = await provider(q).listModels();
    expect(models.map((m) => [m.id, m.label])).toEqual([
      ["sonnet", "Sonnet"],
      ["opus", "Opus"],
    ]);
    expect(models[0]).toMatchObject({ vision: true, tools: true, priceInPerMTok: null });
    expect(closed).toBe(true);
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it("listModels com CLI que trava: tempo esgotado, processo morto e pasta apagada", async () => {
    const pidFile = join(root, "hang-claude.pid");
    rmSync(pidFile, { force: true });
    const hang = join(root, "hang-claude.sh");
    writeFileSync(hang, `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 600\n`, { mode: 0o755 });
    // `query` real do Agent SDK com um `claude` falso que nunca responde ao protocolo de controle.
    // O prazo conta desde a chamada, e subir o SDK + o `sh` leva centenas de ms com a máquina
    // carregada (suíte em paralelo): 500 ms vencia antes de o script gravar o PID. O prazo é folgado
    // e o teste não depende dele: o script nunca responde, então o tempo esgota de qualquer jeito.
    const p = claudeSubscriptionProvider({
      dirs: { claude: claudeDir },
      bin: hang,
      cli,
      tmpRoot,
      listModelsTimeoutMs: LIST_MODELS_TEST_TIMEOUT_MS,
    });
    await expect(p.listModels()).rejects.toThrow(/tempo esgotado/);
    expect(existsSync(pidFile), "o `claude` falso não chegou a subir dentro do prazo").toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 200 && alive(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(alive()).toBe(false);
    expect(readdirSync(tmpRoot).filter((n) => n.startsWith("botbot-claude-"))).toEqual([]);
  }, 30_000);

  it("testConnection usa authStatus", async () => {
    const mk = (loggedIn: boolean) =>
      claudeSubscriptionProvider({
        dirs: { claude: claudeDir },
        query: fakeQuery(() => []),
        cli: { ...cli, authStatus: async () => ({ loggedIn, account: null }) },
        tmpRoot,
      });
    expect(await mk(true).testConnection()).toEqual({ ok: true });
    expect(await mk(false).testConnection()).toEqual({
      ok: false,
      error: "A conta do Claude não está conectada",
    });
  });
});

describe("claudeCli com binário falso", () => {
  const bin = join(root, "fake-claude.sh");
  writeFileSync(
    bin,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  if [ "$CLAUDE_CONFIG_DIR" = "$FAKE_LOGGED_DIR" ] || [ -f "$CLAUDE_CONFIG_DIR/ok" ]; then
    echo '{"loggedIn":true,"email":"x@y.z"}'; exit 0
  fi
  echo '{"loggedIn":false}'; exit 1
fi
echo "$ANTHROPIC_API_KEY|$HOME" > "$CLAUDE_CONFIG_DIR/env.txt"; exit 2
`,
    { mode: 0o755 },
  );

  it("version e authStatus (mesmo com saída 1 quando desconectado)", async () => {
    const c = claudeCli({ bin, configDir: claudeDir, tmpRoot });
    expect(await c.version()).toBe("9.9.9 (Claude Code)");
    expect(await c.authStatus()).toEqual({ loggedIn: false, account: null });
    writeFileSync(join(claudeDir, "ok"), "");
    expect(await c.authStatus()).toEqual({ loggedIn: true, account: "x@y.z" });
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it("cria o tmpRoot que ainda não existe", async () => {
    const missing = join(root, "nao-existe", "tmp");
    rmSync(join(root, "nao-existe"), { recursive: true, force: true });
    expect(await claudeCli({ bin, configDir: claudeDir, tmpRoot: missing }).version()).toBe(
      "9.9.9 (Claude Code)",
    );
    expect(readdirSync(missing)).toEqual([]);
  });

  it("falha do binário (sem JSON) é erro", async () => {
    const bad = join(root, "bad.sh");
    writeFileSync(bad, "#!/bin/sh\necho oops\nexit 3\n", { mode: 0o755 });
    await expect(
      claudeCli({ bin: bad, configDir: claudeDir, tmpRoot }).authStatus(),
    ).rejects.toThrow();
  });
});
