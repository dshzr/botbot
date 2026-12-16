import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { UNKNOWN_ANSWER_MESSAGE } from "@botbot/core";
import { agentRuns, eq, scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

const SECRET = "sk-live-segredo-playground-9876";
const UPSTREAM_BODY = "corpo-do-upstream-nao-pode-vazar";

// Upstream no formato OpenAI que sempre recusa a chave e ecoa o segredo no corpo.
let upstream: Server;
let upstreamUrl = "";
beforeAll(async () => {
  upstream = createServer((req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        error: { message: `${UPSTREAM_BODY} ${req.headers.authorization ?? ""}` },
      }),
    );
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => upstream.close(() => r())));

const s = useTestServer();
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

type SseEvent = { event: string; data: unknown };

function parseSse(body: string): SseEvent[] {
  return body
    .split("\n\n")
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const lines = chunk.split("\n");
      const event = lines.find((l) => l.startsWith("event: "))?.slice(7) ?? "message";
      const data = lines
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      return { event, data: JSON.parse(data) };
    });
}

const msg = (role: "contact" | "attendant" | "human", text: string) => ({
  role,
  text,
  at: new Date().toISOString(),
});

async function createAttendant(name: string) {
  const res = await req({ method: "POST", url: "/api/attendants", payload: { name } });
  expect(res.statusCode).toBe(201);
  return res.json();
}

async function createProvider(payload: object) {
  const res = await req({ method: "POST", url: "/api/providers", payload });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

async function setModel(attendant: { id: string; config: Record<string, unknown> }, model: object) {
  const config = structuredClone(attendant.config) as { model: Record<string, unknown> };
  config.model = { ...config.model, ...model };
  const res = await req({
    method: "PUT",
    url: `/api/attendants/${attendant.id}`,
    payload: { config },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

const play = (id: string, payload: object) =>
  req({ method: "POST", url: `/api/attendants/${id}/playground`, payload });

const runsOf = (attendantId: string) =>
  s.db().select().from(agentRuns).where(eq(agentRuns.attendantId, attendantId));

describe("janela de teste", () => {
  let fakeId = "";

  beforeAll(async () => {
    fakeId = await createProvider({ kind: "fake", name: "Falso" });
  });

  it("provedor fake: emite reply com 'eco: olá', usage, done e grava um agent_runs", async () => {
    const a = await setModel(await createAttendant("Eco"), { providerId: fakeId, model: "eco" });
    const res = await play(a.id, { messages: [msg("contact", "olá")] });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = parseSse(res.body);
    const names = events.map((e) => e.event);
    expect(names).toContain("reply");
    expect(names.at(-1)).toBe("done");
    expect(names).not.toContain("error");
    expect(events.find((e) => e.event === "reply")?.data).toEqual({
      text: "eco: olá",
      handoff: null,
      close: false,
    });
    expect(events.find((e) => e.event === "usage")?.data).toMatchObject({
      inputTokens: expect.any(Number),
      outputTokens: expect.any(Number),
      billing: "api",
    });

    const runs = await runsOf(a.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      conversationId: null,
      attendantVersionId: a.version.id,
      providerKind: "fake",
      billing: "api",
      model: "eco",
      status: "ok",
      error: null,
      costUsd: null,
    });
    expect(runs[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("custo (P7-9): grava cost_usd com o preço do modelo em cache; sem preço → null", async () => {
    const pricedId = await createProvider({ kind: "fake", name: "Falso com preço" });
    const model = (id: string, priceIn: number | null, priceOut: number | null) => ({
      id,
      label: id,
      contextTokens: 8192,
      vision: false,
      tools: true,
      priceInPerMTok: priceIn,
      priceOutPerMTok: priceOut,
    });
    await scoped(s.db(), o.workspaceId()).providers.modelsCache.put(pricedId, [
      model("eco", 3, 15),
      model("sem-preco", null, null),
    ]);

    const a = await setModel(await createAttendant("Custo"), {
      providerId: pricedId,
      model: "eco",
    });
    const res = await play(a.id, { messages: [msg("contact", "quanto custa?")] });
    const usage = parseSse(res.body).find((e) => e.event === "usage")?.data as {
      inputTokens: number;
      outputTokens: number;
      costUsd: number | null;
    };
    const expected = Math.round(usage.inputTokens * 3 + usage.outputTokens * 15) / 1e6;
    expect(expected).toBeGreaterThan(0);
    expect(usage.costUsd).toBe(expected);
    const [run] = await runsOf(a.id);
    expect(run?.billing).toBe("api");
    expect(Number(run?.costUsd)).toBe(expected);

    // Mesmo provedor, modelo fora da lista com preço → null.
    const b = await setModel(await createAttendant("Sem preço"), {
      providerId: pricedId,
      model: "sem-preco",
    });
    await play(b.id, { messages: [msg("contact", "e agora?")] });
    expect((await runsOf(b.id))[0]?.costUsd).toBeNull();
  });

  it("histórico + bloco novo: responde à última mensagem do contato", async () => {
    const a = await setModel(await createAttendant("Eco 2"), { providerId: fakeId, model: "eco" });
    const res = await play(a.id, {
      messages: [
        msg("contact", "primeira"),
        msg("attendant", "resposta"),
        msg("contact", "segunda"),
      ],
    });
    const reply = parseSse(res.body).find((e) => e.event === "reply")?.data as { text: string };
    expect(reply.text).toContain("segunda");
    expect(reply.text).not.toContain("primeira");
  });

  it("ferramenta: emite step com o passo da ferramenta", async () => {
    const a = await setModel(await createAttendant("Eco 3"), { providerId: fakeId, model: "eco" });
    const res = await play(a.id, {
      messages: [msg("contact", "quero humano #ferramenta:passar_para_humano")],
    });
    const events = parseSse(res.body);
    const steps = events.filter((e) => e.event === "step");
    expect(steps).toHaveLength(1);
    expect(steps[0]?.data).toMatchObject({ type: "tool_call", name: "passar_para_humano" });
    const reply = events.find((e) => e.event === "reply")?.data as { handoff: unknown };
    expect(reply.handoff).toMatchObject({ reason: expect.any(String) });
    // Passos vêm antes da resposta.
    const names = events.map((e) => e.event);
    expect(names.indexOf("step")).toBeLessThan(names.indexOf("reply"));
    // O mesmo passo fica gravado no agent_runs (saneado, entrada e saída em texto).
    const [run] = await runsOf(a.id);
    expect(run?.steps).toHaveLength(1);
    expect(run?.steps?.[0]).toMatchObject({
      type: "tool_call",
      name: "passar_para_humano",
      error: null,
      ms: expect.any(Number),
    });
    expect(typeof run?.steps?.[0]?.output).toBe("string");
  });

  it("override de provedor/modelo funciona sem modelo na config", async () => {
    const a = await createAttendant("Sem modelo override");
    const res = await play(a.id, {
      messages: [msg("contact", "oi")],
      override: { providerId: fakeId, model: "eco" },
    });
    expect(res.statusCode).toBe(200);
    expect(parseSse(res.body).find((e) => e.event === "reply")?.data).toMatchObject({
      text: "eco: oi",
    });
  });

  it("sem modelo → 409 attendant_not_ready e nada gravado", async () => {
    const a = await createAttendant("Sem modelo");
    const res = await play(a.id, { messages: [msg("contact", "oi")] });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "attendant_not_ready" });
    expect(await runsOf(a.id)).toHaveLength(0);
  });

  it("provedor de outro workspace (config ou override) → 409", async () => {
    const other = await makeWorkspace(s.db(), "Outro");
    const foreign = await scoped(s.db(), other.id).providers.insert({
      kind: "fake",
      name: "Alheio",
    });
    const a = await setModel(await createAttendant("Alheio"), {
      providerId: foreign.id,
      model: "eco",
    });
    const viaConfig = await play(a.id, { messages: [msg("contact", "oi")] });
    expect(viaConfig.statusCode).toBe(409);
    const viaOverride = await play(a.id, {
      messages: [msg("contact", "oi")],
      override: { providerId: foreign.id, model: "eco" },
    });
    expect(viaOverride.statusCode).toBe(409);
  });

  it("mensagens inválidas → 400", async () => {
    const a = await setModel(await createAttendant("Validação"), {
      providerId: fakeId,
      model: "eco",
    });
    const cases = [
      { messages: [] },
      { messages: [msg("contact", "x".repeat(20_001))] },
      { messages: Array.from({ length: 51 }, () => msg("contact", "oi")) },
      { messages: [{ role: "robô", text: "oi", at: new Date().toISOString() }] },
      { messages: [{ role: "contact", text: "oi", at: "ontem" }] },
      // Nada do contato depois da última resposta: não há o que responder.
      { messages: [msg("contact", "oi"), msg("attendant", "olá")] },
    ];
    for (const payload of cases) {
      const res = await play(a.id, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("invalid_body");
    }
    expect(await runsOf(a.id)).toHaveLength(0);
  });

  it("imagens: só data:image/…;base64 com mediaType igual; senão 400", async () => {
    const a = await setModel(await createAttendant("Imagens"), {
      providerId: fakeId,
      model: "eco",
    });
    const withImage = (url: string, mediaType: string) => ({
      messages: [{ ...msg("contact", "veja"), images: [{ url, mediaType }] }],
    });
    const PNG = "data:image/png;base64,iVBORw0KGgo=";
    const bad = [
      withImage("http://127.0.0.1/x.png", "image/png"),
      withImage("https://example.com/x.png", "image/png"),
      withImage("data:image/svg+xml;base64,PHN2Zz4=", "image/svg+xml"),
      withImage("data:image/png;base64,abc def", "image/png"),
      withImage(PNG, "image/jpeg"),
    ];
    for (const payload of bad) {
      const res = await play(a.id, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("invalid_body");
    }
    const ok = await play(a.id, withImage(PNG, "image/png"));
    expect(ok.statusCode).toBe(200);
    expect(parseSse(ok.body).map((e) => e.event)).toContain("reply");
  });

  it("reserva com provedor de outro workspace é descartada: turno só no principal", {
    timeout: 20_000,
  }, async () => {
    const other = await makeWorkspace(s.db(), "Outro reserva");
    const foreign = await scoped(s.db(), other.id).providers.insert({
      kind: "fake",
      name: "Reserva alheia",
    });
    const brokenId = await createProvider({
      kind: "openai_compatible",
      name: "Quebrado 2",
      baseUrl: upstreamUrl,
      secret: SECRET,
    });
    const a = await setModel(await createAttendant("Reserva alheia"), {
      providerId: brokenId,
      model: "gpt-x",
      fallback: { providerId: foreign.id, model: "eco" },
    });
    const res = await play(a.id, { messages: [msg("contact", "olá")] });
    expect(res.statusCode).toBe(200);
    const events = parseSse(res.body);
    // Se a reserva alheia tivesse rodado, a resposta seria "eco: olá" com usedFallback.
    expect(events.find((e) => e.event === "reply")?.data).toMatchObject({
      text: UNKNOWN_ANSWER_MESSAGE,
    });
    expect(events.find((e) => e.event === "usage")?.data).toMatchObject({
      usedFallback: false,
      model: "gpt-x",
    });
    const runs = await runsOf(a.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: "error",
      providerKind: "openai_compatible",
      model: "gpt-x",
    });
  });

  it("log: linha de conclusão com status e duração", async () => {
    const lines = s.logs.lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.msg === "playground turn finished");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines[0]).toMatchObject({ status: expect.any(String), durationMs: expect.any(Number) });
  });

  it("turno com erro do provedor: emite error e reply sem segredo e grava agent_runs com status error", {
    timeout: 20_000,
  }, async () => {
    const providerId = await createProvider({
      kind: "openai_compatible",
      name: "Quebrado",
      baseUrl: upstreamUrl,
      secret: SECRET,
    });
    const a = await setModel(await createAttendant("Quebrado"), {
      providerId,
      model: "gpt-x",
    });
    const res = await play(a.id, { messages: [msg("contact", "olá")] });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(SECRET);
    expect(res.body).not.toContain(UPSTREAM_BODY);
    const events = parseSse(res.body);
    const names = events.map((e) => e.event);
    expect(names).toContain("error");
    expect(names).toContain("reply");
    expect(names.at(-1)).toBe("done");
    expect(events.find((e) => e.event === "reply")?.data).toMatchObject({
      text: UNKNOWN_ANSWER_MESSAGE,
      handoff: { reason: expect.any(String) },
    });

    const runs = await runsOf(a.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "error", providerKind: "openai_compatible" });
    expect(runs[0]?.error).toBeTruthy();
    expect(runs[0]?.error).not.toContain(SECRET);
    expect(runs[0]?.error).not.toContain(UPSTREAM_BODY);
    expect(s.logs.text).not.toContain(SECRET);
  });
});
