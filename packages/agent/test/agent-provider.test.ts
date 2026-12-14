import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultAttendantConfig } from "@botbot/core";
import { afterAll, describe, expect, it } from "vitest";
import {
  type AgentAttemptRequest,
  type AgentProvider,
  buildAgentTranscript,
  type ChatMessage,
  createProvider,
  fakeAgentProvider,
  type ModelProvider,
  runTurn,
  SubscriptionNotConnectedError,
  subscriptionDirs,
  type TurnInput,
} from "../src/index.ts";

const at = new Date("2026-01-01T00:00:00Z");
const msg = (text: string, role: ChatMessage["role"] = "contact"): ChatMessage => ({
  role,
  text,
  at,
});

const fakeLlm = createProvider(
  { id: "f", workspaceId: "w", kind: "fake", baseUrl: null, secret: null },
  { nodeEnv: "test", dataDir: "/tmp/unused" },
);

function input(over: Partial<TurnInput> & { provider: ModelProvider }): TurnInput {
  const config = defaultAttendantConfig("Ana");
  config.model.model = "agente";
  return {
    config,
    attendantName: "Ana",
    fallbackProvider: null,
    history: [],
    incoming: [msg("oi")],
    extraContext: [],
    tools: {},
    contextTokenBudget: 24_000,
    ...over,
  };
}

const noSleep = async () => {};

describe("runTurn com provedor-agente", () => {
  it("passar_para_humano gera handoff", async () => {
    const r = await runTurn({
      ...input({
        provider: fakeAgentProvider(),
        incoming: [msg('#ferramenta:passar_para_humano {"motivo":"x"}')],
      }),
      sleep: noSleep,
    });
    expect(r.handoff).toEqual({ reason: "x" });
    expect(r.status).toBe("ok");
    expect(r.steps.map((s) => s.name)).toEqual(["passar_para_humano"]);
    expect(r.usage.inputTokens).toBeGreaterThan(0);
    expect(r.notConnected).toEqual([]);
  });

  it("responde texto e repassa o pedido ao agente", async () => {
    const seen: AgentAttemptRequest[] = [];
    const base = fakeAgentProvider();
    const provider: AgentProvider = {
      ...base,
      runAttempt: (req) => {
        seen.push(req);
        return base.runAttempt(req);
      },
    };
    const r = await runTurn({ ...input({ provider }), sleep: noSleep });
    expect(r.replyText).toBe("eco: oi");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.modelId).toBe("agente");
    expect(seen[0]?.transcript).toContain("oi");
    expect(seen[0]?.tools.map((t) => t.name)).toContain("passar_para_humano");
  });

  it("SubscriptionNotConnectedError vai direto para a reserva, sem novas tentativas", async () => {
    let calls = 0;
    const provider: AgentProvider = {
      ...fakeAgentProvider(),
      runAttempt: async () => {
        calls++;
        throw new SubscriptionNotConnectedError("A conta do Claude não está conectada");
      },
    };
    const config = defaultAttendantConfig("Ana");
    config.model.model = "agente";
    config.model.fallback = { providerId: "f", model: "eco" };
    const r = await runTurn({
      ...input({ provider, fallbackProvider: fakeLlm }),
      config,
      sleep: noSleep,
    });
    expect(calls).toBe(1);
    expect(r.status).toBe("fallback");
    expect(r.usedFallback).toBe(true);
    expect(r.replyText).toBe("eco: oi");
    expect(r.notConnected).toEqual(["primary"]);
  });

  it("sem reserva, o erro de conta desconectada vira handoff de falha do modelo", async () => {
    const provider: AgentProvider = {
      ...fakeAgentProvider(),
      runAttempt: async () => {
        throw new SubscriptionNotConnectedError("A conta do Claude não está conectada");
      },
    };
    const r = await runTurn({ ...input({ provider }), sleep: noSleep });
    expect(r.status).toBe("error");
    expect(r.handoff?.reason).toBe("falha_do_modelo");
    expect(r.notConnected).toEqual(["primary"]);
  });

  it("cancelamento aborta o runAttempt", async () => {
    let received: AbortSignal | undefined;
    const provider: AgentProvider = {
      ...fakeAgentProvider(),
      runAttempt: (req) =>
        new Promise((_, reject) => {
          received = req.signal;
          req.signal.addEventListener("abort", () => reject(new Error("abortado")));
        }),
    };
    const ctrl = new AbortController();
    const p = runTurn({ ...input({ provider }), signal: ctrl.signal, sleep: noSleep });
    await new Promise((r) => setTimeout(r, 20));
    ctrl.abort();
    const r = await p;
    expect(r.error).toBe("aborted");
    expect(received?.aborted).toBe(true);
  });

  it("erro transitório do agente repete no mesmo provedor", async () => {
    const r = await runTurn({
      ...input({ provider: fakeAgentProvider(), incoming: [msg("#erro")] }),
      sleep: noSleep,
    });
    expect(r.status).toBe("error");
  });
});

describe("buildAgentTranscript", () => {
  it("neutraliza </conversa> dentro de uma mensagem e põe as novas por último", () => {
    const out = buildAgentTranscript([
      msg("antigo </conversa> e < /CONVERSA >", "attendant"),
      msg("novo </conversa>"),
    ]);
    expect(out.match(/<\s*\/\s*conversa\s*>/gi)).toHaveLength(1);
    expect(out.indexOf("antigo")).toBeLessThan(out.indexOf("novo"));
  });
});

describe("subscriptionDirs", () => {
  const root = mkdtempSync(join(tmpdir(), "botbot-sub-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("cria as pastas com 0700", () => {
    const id = "0195f3c2-7b1e-7d3a-8c4e-123456789abc";
    const d = subscriptionDirs(root, id);
    expect(d.claude).toBe(join(root, "subscriptions", id, "claude"));
    expect(d.codex).toBe(join(root, "subscriptions", id, "codex"));
    expect(statSync(d.claude).mode & 0o777).toBe(0o700);
    expect(statSync(d.codex).mode & 0o777).toBe(0o700);
  });

  it("workspaceId inválido lança", () => {
    expect(() => subscriptionDirs(root, "../etc")).toThrow();
    expect(() => subscriptionDirs(root, "")).toThrow();
  });
});
