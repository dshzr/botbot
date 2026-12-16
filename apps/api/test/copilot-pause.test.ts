import { randomBytes } from "node:crypto";
import {
  type AgentAttemptRequest,
  fakeAgentProvider,
  type ModelProvider,
  createProvider as realCreateProvider,
} from "@botbot/agent";
import { createValkey, eventsChannel } from "@botbot/queue";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { memoryCopilotAccess } from "../src/services/copilot/access.ts";
import type { CopilotRunner } from "../src/services/copilot/runner.ts";
import { createInternalSessions } from "../src/services/copilot-tools/inject.ts";
import { type CopilotTool, defineCopilotTool } from "../src/services/copilot-tools/types.ts";
import { useOwner, useTestServer, valkeyUrl, WEB_URL } from "./helpers.ts";

/**
 * P8-16: depois de uma pausa (confirmar, pergunta), o turno retomado vê, em ordem, a chamada
 * pausada, o desfecho e só então segue; o provedor fake não repete a ferramenta e nenhuma
 * pendência resolvida reabre. Roda com o fake do AI SDK ("Eco") e o fake de agente ("Agente").
 */
const ran: string[] = [];
const catalog: CopilotTool[] = [
  defineCopilotTool({
    name: "apagar_atendente",
    description: "Apaga um atendente",
    inputSchema: z.object({ id: z.string() }),
    risk: "confirmar",
    describeEffect: (args) => `Apagar o atendente ${args.id}`,
    async run(ctx, args) {
      ran.push("apagar_atendente");
      const r = await ctx.inject("DELETE", `/api/attendants/${args.id}`);
      return r.status === 204
        ? { ok: true, summary: "atendente apagado" }
        : { ok: false, erro: "falhou", mensagem: `status ${r.status}` };
    },
  }),
];

/** Transcripts que o fake de agente recebeu (para conferir a ordem do histórico). */
const transcripts: string[] = [];
const agent = fakeAgentProvider();
const recordingAgent: ModelProvider = {
  ...agent,
  runAttempt: async (r: AgentAttemptRequest) => {
    transcripts.push(r.transcript);
    return agent.runAttempt(r);
  },
};

/** Modelo "teimoso": repete sempre a mesma chamada (testa que a pendência não reabre). */
const toolResults: unknown[] = [];
let stubbornArgs: unknown = {};
const stubborn: ModelProvider = {
  type: "agent",
  listModels: async () => [],
  testConnection: async () => ({ ok: true }),
  runAttempt: async (r) => {
    const tool = r.tools.find((t) => t.name === "apagar_atendente");
    toolResults.push(await tool?.execute(stubbornArgs));
    return { text: "tentei", hitStepLimit: false, usage: { inputTokens: 1, outputTokens: 1 } };
  },
};

const channel = eventsChannel(`botbot-test-${randomBytes(4).toString("hex")}`);
const valkey = createValkey(valkeyUrl());
afterAll(async () => {
  await valkey.quit();
});

let runner: CopilotRunner;
const providers: Record<string, string> = {};
const s = useTestServer(
  {},
  {
    realtime: { valkey, eventsChannel: channel },
    createProvider: (rec, o) =>
      rec.id === providers.Agente
        ? recordingAgent
        : rec.id === providers.Teimoso
          ? stubborn
          : realCreateProvider(rec, o),
    copilot: {
      catalog,
      sessions: createInternalSessions(),
      access: memoryCopilotAccess(),
      timeoutMs: 5_000,
      onRunner: (r) => {
        runner = r;
      },
    },
  },
);
const o = useOwner(s);
const req = (opts: InjectOptions) =>
  o.req(s.app(), { ...opts, headers: { origin: WEB_URL, ...opts.headers } });

beforeAll(async () => {
  expect((await req({ method: "POST", url: "/api/copilot/enable", payload: {} })).statusCode).toBe(
    200,
  );
  for (const name of ["Eco", "Agente", "Teimoso"]) {
    const res = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "fake", name },
    });
    expect(res.statusCode).toBe(201);
    providers[name] = res.json().id;
  }
});

type Msg = {
  role: string;
  text: string;
  pending: { id: string; kind: string; status: string } | null;
};

async function messages(threadId: string): Promise<Msg[]> {
  const res = await req({ method: "GET", url: `/api/copilot/threads/${threadId}` });
  expect(res.statusCode).toBe(200);
  return res.json().messages;
}

const pendings = async (threadId: string) =>
  (await messages(threadId)).flatMap((m) => (m.pending ? [m.pending] : []));

async function start(provider: string, text: string) {
  const t = await req({ method: "POST", url: "/api/copilot/threads", payload: {} });
  const id = t.json().thread.id as string;
  const res = await req({
    method: "POST",
    url: `/api/copilot/threads/${id}/turn`,
    payload: { text, providerId: providers[provider], model: "eco" },
  });
  expect(res.statusCode).toBe(202);
  await runner.idle();
  return id;
}

async function respond(threadId: string, body: Record<string, unknown>) {
  const [p] = await pendings(threadId);
  const res = await req({
    method: "POST",
    url: `/api/copilot/threads/${threadId}/answer`,
    payload: { pendingId: p?.id, ...body },
  });
  expect(res.statusCode).toBe(202);
  await runner.idle();
}

async function createAttendant(name: string): Promise<string> {
  const res = await req({ method: "POST", url: "/api/attendants", payload: { name } });
  expect(res.statusCode).toBe(201);
  return res.json().attendant?.id ?? res.json().id;
}

describe.each(["Eco", "Agente"])("Copiloto P8-16 com o fake %s", (provider) => {
  it("pausa, Confirmar roda uma vez e o turno segue sem repetir a ferramenta", async () => {
    ran.length = 0;
    transcripts.length = 0;
    const attendant = await createAttendant(`Pausa ${provider}`);
    const id = await start(provider, `#ferramenta:apagar_atendente {"id":"${attendant}"}`);

    const paused = (await messages(id)).filter((m) => m.role === "copiloto");
    expect(paused).toHaveLength(1);
    expect(paused[0]?.text).toContain("Pedi a confirmação do dono");
    expect(paused[0]?.pending).toMatchObject({ kind: "confirmacao", status: "aberta" });

    await respond(id, { kind: "confirmar" });
    expect(ran).toEqual(["apagar_atendente"]);
    const all = await pendings(id);
    expect(all).toHaveLength(1);
    expect(all[0]?.status).toBe("resolvida");
    const last = (await messages(id)).at(-1);
    expect(last?.role).toBe("copiloto");
    expect(last?.text).toMatch(/^eco: /);
    expect(last?.text).toContain("O dono confirmou");
    expect(last?.text).not.toContain("#ferramenta");
    for (const m of await messages(id)) expect(m.text.trim()).not.toBe("");

    if (provider === "Agente") {
      // Ordem do histórico: pedido → chamada pausada → desfecho (bloco novo).
      const t = transcripts.at(-1) ?? "";
      const call = t.indexOf("#ferramenta:apagar_atendente");
      const pause = t.indexOf("Pedi a confirmação do dono");
      const outcome = t.indexOf("O dono confirmou");
      expect(call).toBeGreaterThanOrEqual(0);
      expect(pause).toBeGreaterThan(call);
      expect(outcome).toBeGreaterThan(pause);
      expect(t.slice(t.indexOf("# Mensagem nova do dono"))).not.toContain("#ferramenta");
    }
  });

  it("Cancelar não roda e o turno segue sem reabrir a pendência", async () => {
    ran.length = 0;
    const attendant = await createAttendant(`Cancela ${provider}`);
    const id = await start(provider, `#ferramenta:apagar_atendente {"id":"${attendant}"}`);
    await respond(id, { kind: "cancelar" });
    expect(ran).toEqual([]);
    const all = await pendings(id);
    expect(all).toHaveLength(1);
    expect(all[0]?.status).toBe("cancelada");
    const last = (await messages(id)).at(-1);
    expect(last?.text).toMatch(/^eco: .*O dono cancelou/s);
    expect((await req({ method: "GET", url: `/api/attendants/${attendant}` })).statusCode).toBe(
      200,
    );
  });

  it("pergunta: a resposta do dono retoma sem perguntar de novo", async () => {
    const id = await start(provider, `#ferramenta:perguntar_ao_dono {"pergunta":"Qual nome?"}`);
    const paused = (await messages(id)).filter((m) => m.role === "copiloto");
    expect(paused[0]?.text).toContain('Perguntei ao dono: "Qual nome?"');
    await respond(id, { kind: "resposta", text: "Ana" });
    const all = await pendings(id);
    expect(all).toHaveLength(1);
    expect(all[0]?.status).toBe("resolvida");
    const last = (await messages(id)).at(-1);
    expect(last?.text).toBe("eco: Ana");
  });
});

describe("Copiloto P8-16: pendência resolvida não reabre", () => {
  it("o modelo repete a mesma chamada depois de Confirmar e recebe o desfecho, sem nova pendência", async () => {
    ran.length = 0;
    toolResults.length = 0;
    const attendant = await createAttendant("Teimoso");
    stubbornArgs = { id: attendant };
    const id = await start("Teimoso", "apaga");
    expect(toolResults[0]).toMatchObject({ status: "aguardando_confirmacao" });
    await respond(id, { kind: "confirmar" });
    expect(ran).toEqual(["apagar_atendente"]);
    expect(toolResults[1]).toMatchObject({ status: "ja_respondida" });
    expect(await pendings(id)).toHaveLength(1);

    // Argumentos diferentes são outra chamada: pedem confirmação de novo.
    stubbornArgs = { id: "outro" };
    const res = await req({
      method: "POST",
      url: `/api/copilot/threads/${id}/turn`,
      payload: { text: "apaga outro", providerId: providers.Teimoso, model: "eco" },
    });
    expect(res.statusCode).toBe(202);
    await runner.idle();
    expect(toolResults[2]).toMatchObject({ status: "aguardando_confirmacao" });
    expect(await pendings(id)).toHaveLength(2);
  });
});
