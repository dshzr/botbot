import { randomUUID } from "node:crypto";
import { memberships, scoped, sql, user } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { MCP_PATH } from "../src/routes/mcp.ts";
import { copilotCredentials } from "../src/services/copilot-credentials.ts";
import { createInternalSessions } from "../src/services/copilot-tools/inject.ts";
import { useOwner, useTestServer, WEB_URL } from "./helpers.ts";

const RATE = 40;
const sessions = createInternalSessions();
const s = useTestServer({}, { mcpRateLimitPerMin: RATE, copilot: { sessions } });
const o = useOwner(s);

let base = "";
/** Todos os tokens emitidos: nenhum pode aparecer nos logs nem nas respostas. */
const issued: string[] = [];
const texts: string[] = [];

const creds = (ws = o.workspaceId()) => copilotCredentials(s.db(), ws);

async function turnToken(userId = o.userId(), ws = o.workspaceId()) {
  await creds(ws).enable(userId);
  const turn = await creds(ws).issueTurn(userId);
  if (!turn) throw new Error("sem ativação");
  issued.push(turn.token);
  return turn;
}

async function connect(token: string) {
  const client = new Client({ name: "teste", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}${MCP_PATH}`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

type Result = { ok: boolean; erro?: string; mensagem?: string; data?: unknown; link?: string };
async function call(client: Client, name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0]?.text ?? "";
  texts.push(text);
  return { result: JSON.parse(text) as Result, isError: r.isError === true };
}

const raw = (token: string | null, body: unknown, method = "POST") =>
  fetch(`${base}${MCP_PATH}`, {
    method,
    headers: {
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
const listBody = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

let other = { ws: "", user: "", attendantId: "" };
beforeAll(async () => {
  const address = await s.app().listen({ port: 0, host: "127.0.0.1" });
  base = address;
  const ws = await makeWorkspace(s.db(), "Outro");
  const userId = `outro-${randomUUID()}`;
  await s
    .db()
    .insert(user)
    .values({ id: userId, name: "Outra", email: `${userId}@x.test` });
  await s.db().insert(memberships).values({ workspaceId: ws.id, userId });
  const att = await scoped(s.db(), ws.id).attendants.insert({ name: "Robô alheio" });
  other = { ws: ws.id, user: userId, attendantId: att.id };
});

describe("MCP interno do Botbot", () => {
  it("lista o catálogo com anotações de risco e confirmar obrigatório", async () => {
    const client = await connect((await turnToken()).token);
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.has("criar_atendente")).toBe(true);
    expect(byName.has("pedir_segredo")).toBe(false);
    expect(byName.has("perguntar_ao_dono")).toBe(false);
    expect(byName.get("listar_atendentes")?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    const del = byName.get("apagar_atendente");
    expect(del?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(del?.inputSchema.required).toContain("confirmar");
    expect(byName.get("criar_atendente")?.inputSchema.required).not.toContain("confirmar");
    await client.close();
  });

  it("cliente MCP real cria um atendente no workspace do dono", async () => {
    const client = await connect((await turnToken()).token);
    const { result, isError } = await call(client, "criar_atendente", {
      nome: "Atendente via MCP",
      instrucoes: "Seja breve.",
    });
    expect(isError).toBe(false);
    expect(result).toMatchObject({ ok: true });
    const list = await scoped(s.db(), o.workspaceId()).attendants.list();
    expect(list.map((a) => a.name)).toContain("Atendente via MCP");
    expect(await scoped(s.db(), other.ws).attendants.list()).toHaveLength(1);
    await client.close();
  });

  it("ferramenta destrutiva sem confirmar:true não executa", async () => {
    const client = await connect((await turnToken()).token);
    const created = await call(client, "criar_atendente", { nome: "Para apagar" });
    const id = (created.result.data as { id: string }).id;

    const blocked = await call(client, "apagar_atendente", { id, nome: "Para apagar" });
    expect(blocked.isError).toBe(true);
    expect(blocked.result).toMatchObject({ ok: false, erro: "confirmacao_necessaria" });
    expect(blocked.result.mensagem).toContain('Apagar o atendente "Para apagar"');
    expect(await scoped(s.db(), o.workspaceId()).attendants.get(id)).not.toBeNull();

    const wrong = await call(client, "apagar_atendente", { id, confirmar: "sim" });
    expect(wrong.result).toMatchObject({ ok: false, erro: "confirmacao_necessaria" });

    const done = await call(client, "apagar_atendente", { id, confirmar: true });
    expect(done.result).toMatchObject({ ok: true });
    expect(await scoped(s.db(), o.workspaceId()).attendants.get(id)).toBeNull();
    await client.close();
  });

  it("isolamento: a credencial só enxerga o workspace do dono dela", async () => {
    const client = await connect((await turnToken()).token);
    const seen = await call(client, "ver_atendente", { id: other.attendantId });
    expect(seen.result).toMatchObject({ ok: false, erro: "nao_encontrado" });
    const del = await call(client, "apagar_atendente", { id: other.attendantId, confirmar: true });
    expect(del.result).toMatchObject({ ok: false, erro: "nao_encontrado" });
    expect(await scoped(s.db(), other.ws).attendants.get(other.attendantId)).not.toBeNull();
    await client.close();

    const theirs = await connect((await turnToken(other.user, other.ws)).token);
    const list = await call(theirs, "listar_atendentes", {});
    expect((list.result.data as { name: string }[]).map((a) => a.name)).toEqual(["Robô alheio"]);
    await theirs.close();
  });

  it("sem credencial, inválida, vencida ou revogada → 401", async () => {
    expect((await raw(null, listBody)).status).toBe(401);
    expect((await raw("bb_cop_inventado", listBody)).status).toBe(401);
    expect((await raw("outro-formato", listBody)).status).toBe(401);

    const expired = await creds().issueTurn(o.userId(), -1000);
    if (!expired) throw new Error("sem ativação");
    issued.push(expired.token);
    expect((await raw(expired.token, listBody)).status).toBe(401);

    const turn = await turnToken();
    expect((await raw(turn.token, listBody)).status).toBe(200);
    await creds().revokeTurn(turn.id);
    expect((await raw(turn.token, listBody)).status).toBe(401);
  });

  it("membro que não é dono (role ≠ owner) → 401 (QA Minor 1)", async () => {
    const turn = await turnToken();
    expect((await raw(turn.token, listBody)).status).toBe(200);
    const setRole = (role: string) =>
      s
        .db()
        .update(memberships)
        .set({ role: role as "owner" })
        .where(sql`${memberships.userId} = ${o.userId()}`);
    await setRole("member");
    try {
      const res = await raw(turn.token, listBody);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/Bearer/i);
    } finally {
      await setRole("owner");
    }
    expect((await raw(turn.token, listBody)).status).toBe(200);
  });

  it("dono que saiu do workspace da credencial → 401", async () => {
    const turn = await turnToken(other.user, other.ws);
    expect((await raw(turn.token, listBody)).status).toBe(200);
    await s.db().delete(memberships).where(sql`${memberships.userId} = ${other.user}`);
    expect((await raw(turn.token, listBody)).status).toBe(401);
  });

  it("desativar o Copiloto no meio do turno: a próxima chamada leva 401", async () => {
    const turn = await turnToken();
    const client = await connect(turn.token);
    expect((await call(client, "listar_atendentes", {})).result.ok).toBe(true);
    await creds().disable(o.userId());
    await expect(client.callTool({ name: "listar_atendentes", arguments: {} })).rejects.toThrow(
      /unauthorized/,
    );
    expect((await raw(turn.token, listBody)).status).toBe(401);
    expect(await creds().issueTurn(o.userId())).toBeNull();
    await client.close().catch(() => {});
  });

  it(`limite de ${RATE} chamadas por minuto por credencial → 429`, async () => {
    const a = await turnToken();
    const statuses: number[] = [];
    for (let i = 0; i < RATE + 2; i += 1) statuses.push((await raw(a.token, listBody)).status);
    expect(statuses.slice(0, RATE).every((st) => st === 200)).toBe(true);
    expect(statuses.slice(RATE)).toEqual([429, 429]);
    // Outra credencial tem a própria janela.
    const b = await turnToken();
    expect((await raw(b.token, listBody)).status).toBe(200);
  });

  it("sem sessão: GET e DELETE → 405", async () => {
    const t = (await turnToken()).token;
    expect((await raw(t, null, "GET")).status).toBe(405);
    expect((await raw(t, null, "DELETE")).status).toBe(405);
  });

  it("auditoria sem argumentos; nenhuma credencial em logs nem respostas", async () => {
    const audit = s.logs.lines.filter((l) => l.includes("mcp: ferramenta"));
    expect(audit.length).toBeGreaterThan(5);
    const line = JSON.parse(audit.find((l) => l.includes("criar_atendente")) ?? "{}");
    expect(line).toMatchObject({ ferramenta: "criar_atendente", resultado: "ok" });
    expect(line.copilotCredentialId).toBeTypeOf("string");
    expect(s.logs.text).toContain("confirmacao_necessaria");
    // Os argumentos (texto do dono) nunca entram no log.
    expect(s.logs.text).not.toContain("Seja breve.");
    expect(s.logs.text).not.toContain("Atendente via MCP");
    expect(issued.length).toBeGreaterThan(8);
    for (const token of issued) {
      expect(s.logs.text).not.toContain(token);
      expect(texts.join("\n")).not.toContain(token);
    }
    expect(s.logs.text).not.toContain("bb_cop_");
    expect(sessions.size()).toBe(0);
  });
});

describe("ativação pelas rotas do Copiloto (T1) usa a credencial do banco (T2)", () => {
  const req = (opts: InjectOptions) =>
    o.req(s.app(), { ...opts, headers: { origin: WEB_URL, ...opts.headers } });

  it("enable/status/disable passam pelo banco e o disable derruba o MCP na hora", async () => {
    const on = await req({ method: "POST", url: "/api/copilot/enable", payload: {} });
    expect(on.json()).toEqual({ enabled: true });
    expect(await creds().status(o.userId())).toMatchObject({ enabled: true });
    const st = await req({ method: "GET", url: "/api/copilot/status" });
    expect(st.json()).toMatchObject({ enabled: true, enabledAt: expect.any(String) });

    const turn = await creds().issueTurn(o.userId());
    if (!turn) throw new Error("sem ativação");
    expect((await raw(turn.token, listBody)).status).toBe(200);

    const off = await req({ method: "POST", url: "/api/copilot/disable", payload: {} });
    expect(off.json()).toEqual({ enabled: false });
    expect(await creds().status(o.userId())).toEqual({ enabled: false, enabledAt: null });
    expect((await raw(turn.token, listBody)).status).toBe(401);
    expect(await creds().issueTurn(o.userId())).toBeNull();
  });
});
