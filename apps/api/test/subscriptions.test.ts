import { randomUUID } from "node:crypto";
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
import {
  type AgentProvider,
  createProvider,
  fakeAgentProvider,
  SubscriptionNotConnectedError,
} from "@botbot/agent";
import { aiProviders, eq, memberships } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Clock,
  createSubscriptionManager,
  START_TIMEOUT_MS,
} from "../src/services/subscription-login.ts";
import { useOwner, useTestServer } from "./helpers.ts";

/** Textos parecidos com token que os CLIs falsos imprimem: nunca podem sair da API. */
const LEAKS = ["VAZAMENTOclaude", "VAZAMENTOcodex", "sk-ant-oat01", "refresh_token", "eyJhbGci"];
const TEN_MINUTES = 10 * 60_000;

/** Relógio controlado pelo teste: `advance` dispara os prazos vencidos. */
class FakeClock implements Clock {
  t = 1_000_000;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now() {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number) {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown) {
    this.timers.delete(handle as number);
  }
  advance(ms: number) {
    this.t += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.at <= this.t) {
        this.timers.delete(id);
        timer.fn();
      }
    }
  }
}

const root = mkdtempSync(join(tmpdir(), "botbot-subs-"));
const dataDir = join(root, "data");
const fakeDir = join(root, "fake");
for (const d of [dataDir, fakeDir]) mkdirSync(d, { recursive: true });

/** Lançador `sh` que roda o CLI falso em TypeScript com o `node` atual. */
function launcher(name: string, fixture: string): string {
  const path = join(root, name);
  const script = fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url));
  writeFileSync(
    path,
    `#!/bin/sh\nFAKE_DIR='${fakeDir}' exec '${process.execPath}' '${script}' "$@"\n`,
  );
  chmodSync(path, 0o755);
  return path;
}
const claudeBin = launcher("claude", "fake-claude-cli.ts");
const codexBin = launcher("codex", "fake-codex-cli.ts");

const clock = new FakeClock();
const manager = createSubscriptionManager({
  dataDir,
  claudeBin,
  codexBin,
  clock,
  tmpRoot: root,
});

/** Provedor da assinatura cujo turno falha com "não conectada" (R5). */
const notConnectedAgent: AgentProvider = {
  ...fakeAgentProvider(),
  runAttempt: async () => {
    throw new SubscriptionNotConnectedError("A conta do Claude não está conectada");
  },
};

const s = useTestServer(
  { BOTBOT_DATA_DIR: dataDir, CLAUDE_BIN: claudeBin, CODEX_BIN: codexBin },
  {
    subscriptions: manager,
    createProvider: (rec, opts) =>
      rec.kind === "claude_subscription" ? notConnectedAgent : createProvider(rec, opts),
  },
);
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

/** Todas as respostas vistas no teste, para conferir que nada da saída do CLI vazou. */
const bodies: string[] = [];
async function call(opts: InjectOptions) {
  const res = await req(opts);
  bodies.push(res.body);
  return res;
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor<T>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 5000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - start > ms) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
}

const pidOf = async (name: string) => {
  const file = join(fakeDir, name);
  await waitFor(
    () => existsSync(file),
    (v) => v,
  );
  return Number(readFileSync(file, "utf8"));
};

const loginState = (kind: string, id: string) =>
  call({ method: "GET", url: `/api/subscriptions/${kind}/login/${id}` });

async function waitState(kind: string, id: string, state: string) {
  const res = await waitFor(
    () => loginState(kind, id),
    (r) => r.statusCode === 200 && r.json().state === state,
  );
  return res.json();
}

const providerRow = async (kind: "claude_subscription" | "chatgpt_subscription") => {
  const rows = await s.db().select().from(aiProviders).where(eq(aiProviders.kind, kind));
  return rows.find((r) => r.workspaceId === o.workspaceId()) ?? null;
};

beforeEach(() => {
  rmSync(fakeDir, { recursive: true, force: true });
  mkdirSync(fakeDir, { recursive: true });
});

afterAll(async () => {
  await manager.shutdown();
  rmSync(root, { recursive: true, force: true });
});

describe("assinaturas: aviso de risco e login", () => {
  it("login sem aviso de risco → 409 aviso_de_risco_pendente", async () => {
    const res = await call({ method: "POST", url: "/api/subscriptions/claude/login" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "aviso_de_risco_pendente" });
  });

  it("tipo desconhecido → 404", async () => {
    const res = await call({ method: "POST", url: "/api/subscriptions/gemini/risk-ack" });
    expect(res.statusCode).toBe(404);
  });

  it("risk-ack cria o provedor com a confirmação gravada", async () => {
    const res = await call({ method: "POST", url: "/api/subscriptions/claude/risk-ack" });
    expect(res.statusCode).toBe(200);
    const row = await providerRow("claude_subscription");
    expect(row?.riskAcknowledgedAt).toBeInstanceOf(Date);
    expect(res.json()).toMatchObject({ providerId: row?.id });
  });

  it("Claude com código colado → conectado e GET /api/providers mostra ok", async () => {
    const start = await call({ method: "POST", url: "/api/subscriptions/claude/login" });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toEqual({
      loginId: expect.any(String),
      url: "https://claude.ai/oauth/authorize?code=true&client_id=fake&state=fake-state",
      userCode: null,
      needsCode: true,
    });
    const { loginId } = start.json();
    expect((await loginState("claude", loginId)).json()).toEqual({
      state: "aguardando",
      error: null,
    });

    const code = await call({
      method: "POST",
      url: `/api/subscriptions/claude/login/${loginId}/code`,
      payload: { code: "codigo-certo" },
    });
    expect(code.statusCode).toBe(204);
    expect(await waitState("claude", loginId, "conectado")).toEqual({
      state: "conectado",
      error: null,
    });

    const list = await call({ method: "GET", url: "/api/providers" });
    const claude = list.json().find((p: { kind: string }) => p.kind === "claude_subscription");
    expect(claude).toMatchObject({
      status: "ok",
      account: "conta@example.com",
      cliVersion: "2.1.347 (Claude Code)",
    });
    const pid = await pidOf("claude-login.pid");
    expect(
      await waitFor(
        () => isAlive(pid),
        (v) => !v,
      ),
    ).toBe(false);
  });

  it("status das assinaturas fica em cache por 60 s", async () => {
    const row = await providerRow("claude_subscription");
    // Some o login sem a API saber: até o cache vencer, continua "ok".
    rmSync(join(dataDir, "subscriptions", o.workspaceId(), "claude", "fake-logged-in"));
    const cached = (await call({ method: "GET", url: "/api/providers" })).json();
    expect(cached.find((p: { id: string }) => p.id === row?.id).status).toBe("ok");
    clock.advance(61_000);
    const fresh = (await call({ method: "GET", url: "/api/providers" })).json();
    expect(fresh.find((p: { id: string }) => p.id === row?.id)).toMatchObject({
      status: "nao_conectado",
      account: null,
    });
    writeFileSync(
      join(dataDir, "subscriptions", o.workspaceId(), "claude", "fake-logged-in"),
      "conta@example.com",
    );
    clock.advance(61_000);
  });

  it("código errado → erro sem texto do CLI", async () => {
    const { loginId } = (
      await call({ method: "POST", url: "/api/subscriptions/claude/login" })
    ).json();
    await call({
      method: "POST",
      url: `/api/subscriptions/claude/login/${loginId}/code`,
      payload: { code: "codigo-errado" },
    });
    const body = await waitState("claude", loginId, "erro");
    expect(body.error).toEqual(expect.any(String));
    for (const leak of LEAKS) expect(body.error).not.toContain(leak);
    const again = await call({
      method: "POST",
      url: `/api/subscriptions/claude/login/${loginId}/code`,
      payload: { code: "codigo-certo" },
    });
    expect(again.statusCode).toBe(409);
  });

  it("ChatGPT por código de dispositivo → conectado", async () => {
    expect(
      (await call({ method: "POST", url: "/api/subscriptions/chatgpt/risk-ack" })).statusCode,
    ).toBe(200);
    const start = await call({ method: "POST", url: "/api/subscriptions/chatgpt/login" });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toEqual({
      loginId: expect.any(String),
      url: "https://auth.openai.com/codex/device",
      userCode: "ABCD-EFGH",
      needsCode: false,
    });
    const { loginId } = start.json();
    writeFileSync(join(fakeDir, "codex-approve"), "1");
    await waitState("chatgpt", loginId, "conectado");
    const list = (await call({ method: "GET", url: "/api/providers" })).json();
    expect(list.find((p: { kind: string }) => p.kind === "chatgpt_subscription")).toMatchObject({
      status: "ok",
      account: null,
      cliVersion: "codex-cli 0.177.4",
    });
    const pid = await pidOf("codex-login.pid");
    expect(
      await waitFor(
        () => isAlive(pid),
        (v) => !v,
      ),
    ).toBe(false);
  });

  it("login abandonado → processo morto no tempo limite (10 min)", async () => {
    const { loginId } = (
      await call({ method: "POST", url: "/api/subscriptions/claude/login" })
    ).json();
    const pid = await pidOf("claude-login.pid");
    expect(isAlive(pid)).toBe(true);
    clock.advance(TEN_MINUTES - 1000);
    expect((await loginState("claude", loginId)).json().state).toBe("aguardando");
    expect(isAlive(pid)).toBe(true);
    clock.advance(1000);
    expect((await loginState("claude", loginId)).json().state).toBe("expirado");
    expect(
      await waitFor(
        () => isAlive(pid),
        (v) => !v,
      ),
    ).toBe(false);
  });

  it("segundo login mata o primeiro", async () => {
    const first = (await call({ method: "POST", url: "/api/subscriptions/claude/login" })).json();
    const pid1 = await pidOf("claude-login.pid");
    rmSync(join(fakeDir, "claude-login.pid"));
    const second = (await call({ method: "POST", url: "/api/subscriptions/claude/login" })).json();
    const pid2 = await pidOf("claude-login.pid");
    expect(pid2).not.toBe(pid1);
    expect(
      await waitFor(
        () => isAlive(pid1),
        (v) => !v,
      ),
    ).toBe(false);
    expect(isAlive(pid2)).toBe(true);
    expect((await loginState("claude", first.loginId)).statusCode).toBe(404);
    expect((await loginState("claude", second.loginId)).json().state).toBe("aguardando");
  });

  it("workspace B não vê nem controla o login do A (404)", async () => {
    const { loginId } = (
      await call({ method: "POST", url: "/api/subscriptions/claude/login" })
    ).json();
    const other = await makeWorkspace(s.db(), "Vizinho");
    await s
      .db()
      .update(memberships)
      .set({ workspaceId: other.id })
      .where(eq(memberships.userId, o.userId()));
    try {
      expect((await loginState("claude", loginId)).statusCode).toBe(404);
      const code = await call({
        method: "POST",
        url: `/api/subscriptions/claude/login/${loginId}/code`,
        payload: { code: "codigo-certo" },
      });
      expect(code.statusCode).toBe(404);
    } finally {
      await s
        .db()
        .update(memberships)
        .set({ workspaceId: o.workspaceId() })
        .where(eq(memberships.userId, o.userId()));
    }
    expect((await loginState("claude", loginId)).json().state).toBe("aguardando");
  });

  it("DELETE roda o logout, apaga a pasta de credenciais e o provedor", async () => {
    const dir = join(dataDir, "subscriptions", o.workspaceId(), "codex");
    expect(existsSync(dir)).toBe(true);
    const res = await call({ method: "DELETE", url: "/api/subscriptions/chatgpt" });
    expect(res.statusCode).toBe(204);
    expect(existsSync(join(fakeDir, "codex-logout.called"))).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(await providerRow("chatgpt_subscription")).toBeNull();
    const list = (await call({ method: "GET", url: "/api/providers" })).json();
    expect(list.some((p: { kind: string }) => p.kind === "chatgpt_subscription")).toBe(false);
  });

  it("DELETE também encerra o login em andamento", async () => {
    await call({ method: "POST", url: "/api/subscriptions/chatgpt/risk-ack" });
    await call({ method: "POST", url: "/api/subscriptions/chatgpt/login" });
    const pid = await pidOf("codex-login.pid");
    expect((await call({ method: "DELETE", url: "/api/subscriptions/chatgpt" })).statusCode).toBe(
      204,
    );
    expect(
      await waitFor(
        () => isAlive(pid),
        (v) => !v,
      ),
    ).toBe(false);
  });

  it("R5: turno com a conta desconectada deixa o provedor com status erro", async () => {
    const row = await providerRow("claude_subscription");
    const created = (
      await call({ method: "POST", url: "/api/attendants", payload: { name: "Assinante" } })
    ).json();
    const config = structuredClone(created.config);
    config.model = { ...config.model, providerId: row?.id, model: "claude-sonnet" };
    expect(
      (
        await call({
          method: "PUT",
          url: `/api/attendants/${created.id}`,
          payload: { config },
        })
      ).statusCode,
    ).toBe(200);
    // Antes do turno o status vem do CLI (logado) e fica em cache.
    const before = (await call({ method: "GET", url: "/api/providers" })).json();
    expect(before.find((p: { id: string }) => p.id === row?.id).status).toBe("ok");

    const play = await call({
      method: "POST",
      url: `/api/attendants/${created.id}/playground`,
      payload: { messages: [{ role: "contact", text: "olá", at: new Date().toISOString() }] },
    });
    expect(play.statusCode).toBe(200);
    const updated = await providerRow("claude_subscription");
    expect(updated).toMatchObject({
      status: "error",
      lastError: "A conta do Claude não está conectada",
    });
    const after = (await call({ method: "GET", url: "/api/providers" })).json();
    expect(after.find((p: { id: string }) => p.id === row?.id)).toMatchObject({
      status: "erro",
      lastError: "A conta do Claude não está conectada",
    });
  });

  it("código com quebra de linha → 400", async () => {
    const res = await call({
      method: "POST",
      url: `/api/subscriptions/claude/login/${randomUUID()}/code`,
      payload: { code: "codigo-certo\nauth logout" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("código com mais de 2000 caracteres → 400", async () => {
    const res = await call({
      method: "POST",
      url: `/api/subscriptions/claude/login/${randomUUID()}/code`,
      payload: { code: "a".repeat(2001) },
    });
    expect(res.statusCode).toBe(400);
  });

  it("CLI que não mostra o link a tempo → 502 login_indisponivel e processo morto", async () => {
    writeFileSync(join(fakeDir, "claude-no-link"), "1");
    const pending = call({ method: "POST", url: "/api/subscriptions/claude/login" });
    const pid = await pidOf("claude-login.pid");
    expect(isAlive(pid)).toBe(true);
    // Prazo do link pelo relógio injetável (30 s), sem esperar de verdade.
    clock.advance(START_TIMEOUT_MS);
    const res = await pending;
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: "login_indisponivel" });
    expect(
      await waitFor(
        () => isAlive(pid),
        (v) => !v,
      ),
    ).toBe(false);
  });

  it("DELETE /api/providers/:id de assinatura desconecta antes de apagar", async () => {
    await call({ method: "POST", url: "/api/subscriptions/chatgpt/risk-ack" });
    const row = await providerRow("chatgpt_subscription");
    await call({ method: "POST", url: "/api/subscriptions/chatgpt/login" });
    const pid = await pidOf("codex-login.pid");
    const dir = join(dataDir, "subscriptions", o.workspaceId(), "codex");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "fake-logged-in"), "1");

    const res = await call({ method: "DELETE", url: `/api/providers/${row?.id}` });
    expect(res.statusCode).toBe(204);
    expect(existsSync(join(fakeDir, "codex-logout.called"))).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(await providerRow("chatgpt_subscription")).toBeNull();
    expect(
      await waitFor(
        () => isAlive(pid),
        (v) => !v,
      ),
    ).toBe(false);
  });

  it("duplo clique no login: os dois respondem e só o último fica valendo", async () => {
    const [a, b] = await Promise.all([
      call({ method: "POST", url: "/api/subscriptions/claude/login" }),
      call({ method: "POST", url: "/api/subscriptions/claude/login" }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const states = await Promise.all(
      [a, b].map(async (r) => (await loginState("claude", r.json().loginId)).statusCode),
    );
    expect(states.sort()).toEqual([200, 404]);
  });

  it("dois start() simultâneos num gerenciador próprio: nenhum órfão depois do logout e do shutdown", async () => {
    // Gerenciador só deste teste: o `shutdown()` não afeta o do servidor.
    const own = createSubscriptionManager({
      dataDir: join(root, "own-data"),
      claudeBin,
      codexBin,
      clock: new FakeClock(),
      tmpRoot: root,
    });
    const ws = randomUUID();
    const pidsFile = join(fakeDir, "claude-login.pids");
    const pids = () =>
      existsSync(pidsFile)
        ? readFileSync(pidsFile, "utf8").split("\n").filter(Boolean).map(Number)
        : [];
    // Os dois entram antes de qualquer um registrar o login (a janela do `await mkdtemp`).
    const results = await Promise.allSettled([own.start(ws, "claude"), own.start(ws, "claude")]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    const started = await waitFor(pids, (v) => v.length >= 2);
    expect(started).toHaveLength(2);

    await own.logout(ws, "claude");
    await own.shutdown();
    for (const pid of started) {
      expect(
        await waitFor(
          () => isAlive(pid),
          (v) => !v,
        ),
      ).toBe(false);
    }
    await expect(own.start(ws, "claude")).rejects.toThrow();
  });
});

const status = (kind: string) => call({ method: "GET", url: `/api/subscriptions/${kind}` });
const claudeMarker = () =>
  join(dataDir, "subscriptions", o.workspaceId(), "claude", "fake-logged-in");
const loginDirs = () => readdirSync(root).filter((n) => n.startsWith("botbot-login-"));

describe("GET /api/subscriptions/:kind", () => {
  it("sem linha no banco: not_connected, com a versão do CLI", async () => {
    expect(await providerRow("chatgpt_subscription")).toBeNull();
    const res = await status("chatgpt");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      kind: "chatgpt",
      providerId: null,
      status: "not_connected",
      account: null,
      cliVersion: "codex-cli 0.177.4",
      riskAcknowledgedAt: null,
      lastError: null,
    });
  });

  it("erro do R5: CLI logado, mas o último turno marcou a conta como desconectada", async () => {
    const row = await providerRow("claude_subscription");
    expect(row).toMatchObject({ status: "error" });
    const res = await status("claude");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      kind: "claude",
      providerId: row?.id,
      status: "error",
      account: "conta@example.com",
      cliVersion: "2.1.347 (Claude Code)",
      riskAcknowledgedAt: row?.riskAcknowledgedAt?.toISOString(),
      lastError: "A conta do Claude não está conectada",
    });
    // Mesma regra do GET /api/providers.
    const list = (await call({ method: "GET", url: "/api/providers" })).json();
    expect(list.find((p: { id: string }) => p.id === row?.id).status).toBe("erro");
  });

  it("conectado depois do teste de conexão", async () => {
    const row = await providerRow("claude_subscription");
    const test = await call({ method: "POST", url: `/api/providers/${row?.id}/test` });
    expect(test.json()).toMatchObject({ ok: true });
    const res = await status("claude");
    expect(res.json()).toMatchObject({
      providerId: row?.id,
      status: "connected",
      account: "conta@example.com",
      lastError: null,
    });
  });

  it("POST /api/providers/:id/test de assinatura invalida o cache de status", async () => {
    const row = await providerRow("claude_subscription");
    expect((await status("claude")).json().status).toBe("connected");
    // O login some sem a API saber; sem invalidar, o cache seguraria "connected" por 60 s.
    rmSync(claudeMarker());
    try {
      await call({ method: "POST", url: `/api/providers/${row?.id}/test` });
      expect((await status("claude")).json()).toMatchObject({
        status: "not_connected",
        account: null,
      });
    } finally {
      writeFileSync(claudeMarker(), "conta@example.com");
      manager.invalidate(o.workspaceId(), "claude");
    }
  });

  it("kind inválido → 404", async () => {
    expect((await status("gemini")).statusCode).toBe(404);
  });
});

describe("DELETE /api/subscriptions/:kind/login/:loginId", () => {
  const cancel = (kind: string, id: string) =>
    call({ method: "DELETE", url: `/api/subscriptions/${kind}/login/${id}` });

  it("cancela o login em andamento: processo morto, pasta temporária apagada, credenciais intactas", async () => {
    const row = await providerRow("claude_subscription");
    const start = await call({ method: "POST", url: "/api/subscriptions/claude/login" });
    expect(start.statusCode).toBe(200);
    const { loginId } = start.json();
    const pid = await pidOf("claude-login.pid");
    expect(isAlive(pid)).toBe(true);

    const res = await cancel("claude", loginId);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    expect(
      await waitFor(
        () => isAlive(pid),
        (v) => !v,
      ),
    ).toBe(false);
    expect(await waitFor(loginDirs, (v) => v.length === 0)).toEqual([]);
    expect((await loginState("claude", loginId)).statusCode).toBe(404);
    // Nunca mexe nas credenciais salvas nem na linha do provedor.
    expect(readFileSync(claudeMarker(), "utf8")).toBe("conta@example.com");
    expect(existsSync(join(fakeDir, "claude-logout.called"))).toBe(false);
    expect(await providerRow("claude_subscription")).toMatchObject({ id: row?.id });
    // Cancelar de novo: já terminou.
    expect((await cancel("claude", loginId)).statusCode).toBe(404);
  });

  it("login desconhecido → 404", async () => {
    expect((await cancel("claude", randomUUID())).statusCode).toBe(404);
    expect((await cancel("claude", "nao-e-uuid")).statusCode).toBe(404);
    expect((await cancel("gemini", randomUUID())).statusCode).toBe(404);
  });

  it("login já concluído → 404, sem tocar nas credenciais", async () => {
    const { loginId } = (
      await call({ method: "POST", url: "/api/subscriptions/claude/login" })
    ).json();
    await call({
      method: "POST",
      url: `/api/subscriptions/claude/login/${loginId}/code`,
      payload: { code: "codigo-certo" },
    });
    await waitState("claude", loginId, "conectado");
    expect((await cancel("claude", loginId)).statusCode).toBe(404);
    expect(readFileSync(claudeMarker(), "utf8")).toBe("conta@example.com");
    expect(await providerRow("claude_subscription")).not.toBeNull();
  });

  it("login de outro workspace → 404 e o login continua", async () => {
    const { loginId } = (
      await call({ method: "POST", url: "/api/subscriptions/claude/login" })
    ).json();
    const pid = await pidOf("claude-login.pid");
    const other = await makeWorkspace(s.db(), "Vizinho 2");
    await s
      .db()
      .update(memberships)
      .set({ workspaceId: other.id })
      .where(eq(memberships.userId, o.userId()));
    try {
      expect((await cancel("claude", loginId)).statusCode).toBe(404);
    } finally {
      await s
        .db()
        .update(memberships)
        .set({ workspaceId: o.workspaceId() })
        .where(eq(memberships.userId, o.userId()));
    }
    expect(isAlive(pid)).toBe(true);
    expect((await loginState("claude", loginId)).json().state).toBe("aguardando");
    expect((await cancel("claude", loginId)).statusCode).toBe(204);
    expect(
      await waitFor(
        () => isAlive(pid),
        (v) => !v,
      ),
    ).toBe(false);
  });

  it("nada da saída do CLI aparece nas respostas nem no log", () => {
    const all = `${bodies.join("\n")}\n${s.logs.text}`;
    for (const leak of LEAKS) expect(all).not.toContain(leak);
  });
});
