import { describe, expect, it } from "vitest";
import {
  agentRuns,
  DuplicateShortcutError,
  eq,
  getByPublicKey,
  getBySlug,
  newId,
  scoped,
} from "../src/index.ts";
import { makeWorkspace, useTestDb } from "../src/testing.ts";

const t = useTestDb();

async function twoWorkspaces() {
  const db = t.db();
  return { db, a: await makeWorkspace(db, "A"), b: await makeWorkspace(db, "B") };
}

/** Caixa, contato e conversa aberta no workspace `ws`. */
async function seed(ws: ReturnType<typeof scoped>, externalId = "visitante-1") {
  const inbox = await ws.inboxes.insert({ name: "Site", channel: "widget" });
  const contact = await ws.contacts.upsertByExternalId(inbox.id, externalId, { name: "Maria" });
  const conversation = await ws.conversations.insert({
    inboxId: inbox.id,
    contactId: contact.id,
  });
  return { inbox, contact, conversation };
}

describe("caixas de entrada", () => {
  it("insere com padrões: modo bot, ativa, janela de 4 s e chave pública aleatória e única", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const one = await ws.inboxes.insert({ name: "Site", channel: "widget" });
    const two = await ws.inboxes.insert({ name: "Loja", channel: "widget" });
    expect(one).toMatchObject({
      workspaceId: a.id,
      mode: "bot",
      status: "ativa",
      attendantId: null,
      groupingWindowMs: 4000,
      autoReturnHours: null,
      handoffMessage: "Vou chamar alguém da equipe para continuar, só um instante.",
      schedule: { days: {} },
      config: {},
    });
    expect(one.publicKey).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(one.publicKey).not.toBe(two.publicKey);
  });

  it("janela de agrupamento fora de 1000–30000 ms → erro", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    await expect(
      ws.inboxes.insert({ name: "X", channel: "widget", groupingWindowMs: 999 }),
    ).rejects.toThrow();
    await expect(
      ws.inboxes.insert({ name: "X", channel: "widget", groupingWindowMs: 30001 }),
    ).rejects.toThrow();
  });

  it("filtra por canal, modo, destino, status e nome", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const att = await ws.attendants.insert({ name: "Ana" });
    const site = await ws.inboxes.insert({ name: "Site", channel: "widget", attendantId: att.id });
    const page = await ws.inboxes.insert({
      name: "Página de vendas",
      channel: "pagina_publica",
      mode: "humano",
      config: { slug: "vendas" },
    });
    const old = await ws.inboxes.insert({ name: "Antiga", channel: "widget" });
    await ws.inboxes.update(old.id, { status: "encerrada" });
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

    expect(ids(await ws.inboxes.list())).toEqual(ids([site, page]));
    expect(ids(await ws.inboxes.list({ status: "encerrada" }))).toEqual([old.id]);
    expect(ids(await ws.inboxes.list({ channel: "pagina_publica" }))).toEqual([page.id]);
    expect(ids(await ws.inboxes.list({ mode: "humano" }))).toEqual([page.id]);
    expect(ids(await ws.inboxes.list({ destination: "atendente" }))).toEqual([site.id]);
    expect(ids(await ws.inboxes.list({ destination: "humano" }))).toEqual([page.id]);
    expect(ids(await ws.inboxes.list({ q: "VENDAS" }))).toEqual([page.id]);
  });

  it("recusa atendente de outro workspace", async () => {
    const { db, a, b } = await twoWorkspaces();
    const attB = await scoped(db, b.id).attendants.insert({ name: "B" });
    const ws = scoped(db, a.id);
    await expect(
      ws.inboxes.insert({ name: "Site", channel: "widget", attendantId: attB.id }),
    ).rejects.toThrow(/atendente/);
    const inbox = await ws.inboxes.insert({ name: "Site", channel: "widget" });
    await expect(ws.inboxes.update(inbox.id, { attendantId: attB.id })).rejects.toThrow(
      /atendente/,
    );
  });

  it("slug da página pública é único entre todos os workspaces", async () => {
    const { db, a, b } = await twoWorkspaces();
    await scoped(db, a.id).inboxes.insert({
      name: "P",
      channel: "pagina_publica",
      config: { slug: "loja" },
    });
    await expect(
      scoped(db, b.id).inboxes.insert({
        name: "P",
        channel: "pagina_publica",
        config: { slug: "loja" },
      }),
    ).rejects.toThrow();
  });
});

describe("consultas públicas (sem workspace)", () => {
  it("getByPublicKey só acha caixa ativa e devolve só os campos públicos", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const inbox = await ws.inboxes.insert({
      name: "Site",
      channel: "widget",
      config: { color: "#0a84ff", allowedDomains: ["loja.com.br"] },
      outOfHoursMessage: "não deve sair",
    });
    expect(await getByPublicKey(db, inbox.publicKey)).toEqual({
      id: inbox.id,
      workspaceId: a.id,
      channel: "widget",
      config: { color: "#0a84ff", allowedDomains: ["loja.com.br"] },
      status: "ativa",
      publicKey: inbox.publicKey,
    });
    expect(await getByPublicKey(db, "chave-que-nao-existe")).toBeNull();
    await ws.inboxes.update(inbox.id, { status: "encerrada" });
    expect(await getByPublicKey(db, inbox.publicKey)).toBeNull();
  });

  it("getBySlug acha só página pública ativa", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const page = await ws.inboxes.insert({
      name: "P",
      channel: "pagina_publica",
      config: { slug: "atendimento", title: "Fale conosco" },
    });
    expect(await getBySlug(db, "atendimento")).toEqual({
      id: page.id,
      workspaceId: a.id,
      channel: "pagina_publica",
      config: { slug: "atendimento", title: "Fale conosco" },
      status: "ativa",
      publicKey: page.publicKey,
    });
    expect(await getBySlug(db, "outra")).toBeNull();
    await ws.inboxes.update(page.id, { status: "encerrada" });
    expect(await getBySlug(db, "atendimento")).toBeNull();
  });
});

describe("contatos", () => {
  it("upsertByExternalId cria uma vez e depois atualiza o último contato", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const inbox = await ws.inboxes.insert({ name: "Site", channel: "widget" });
    const first = await ws.contacts.upsertByExternalId(inbox.id, "v1", { name: "Maria" });
    expect(first).toMatchObject({ inboxId: inbox.id, externalId: "v1", name: "Maria", notes: "" });
    const again = await ws.contacts.upsertByExternalId(inbox.id, "v1", { phone: "+5511999990000" });
    expect(again.id).toBe(first.id);
    // Sem nome no segundo contato: mantém o que já tinha.
    expect(again).toMatchObject({ name: "Maria", phone: "+5511999990000" });
    expect(again.lastSeenAt.getTime()).toBeGreaterThanOrEqual(first.lastSeenAt.getTime());
    expect(again.firstSeenAt.getTime()).toBe(first.firstSeenAt.getTime());
    const updated = await ws.contacts.update(first.id, { notes: "Cliente antiga" });
    expect(updated?.notes).toBe("Cliente antiga");
  });
});

describe("conversas", () => {
  it("openFor acha a conversa aberta e ignora encerradas", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, contact, conversation } = await seed(ws);
    expect((await ws.conversations.openFor(contact.id))?.id).toBe(conversation.id);

    const closed = await ws.conversations.setState(conversation.id, "encerrada");
    expect(closed).toMatchObject({ state: "encerrada", closedAt: expect.any(Date) });
    expect(await ws.conversations.openFor(contact.id)).toBeNull();

    const next = await ws.conversations.insert({ inboxId: inbox.id, contactId: contact.id });
    expect((await ws.conversations.openFor(contact.id))?.id).toBe(next.id);
  });

  it("no máximo uma conversa aberta por contato", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, contact } = await seed(ws);
    await expect(
      ws.conversations.insert({ inboxId: inbox.id, contactId: contact.id }),
    ).rejects.toThrow();
  });

  it("setState para humano guarda o motivo; touch marca quem falou por último", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { conversation } = await seed(ws);
    const human = await ws.conversations.setState(conversation.id, "humano", {
      handoffReason: "pediu atendente",
    });
    expect(human).toMatchObject({ state: "humano", handoffReason: "pediu atendente" });
    const at = new Date(Date.now() + 60_000);
    const touched = await ws.conversations.touch(conversation.id, "bot", at);
    expect(touched).toMatchObject({ lastMessageFrom: "bot", lastActivityAt: at });
  });

  it("filtros abertas, bot, humano, encerradas e todas, mais a busca escapada", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const inbox = await ws.inboxes.insert({ name: "Site", channel: "widget" });
    const mk = async (externalId: string, name: string, phone: string | null = null) => {
      const contact = await ws.contacts.upsertByExternalId(inbox.id, externalId, { name, phone });
      return ws.conversations.insert({ inboxId: inbox.id, contactId: contact.id });
    };
    const say = (conversationId: string, text: string, externalId: string) =>
      ws.messages.insertInbound({
        conversationId,
        inboxId: inbox.id,
        kind: "text",
        text,
        externalId,
      });
    const human = await mk("c1", "Ana Lima", "+5511911112222");
    await ws.conversations.setState(human.id, "humano");
    const withBot = await mk("c3", "Carla");
    const discount = await mk("c5", "Eva");
    const closed = await mk("c4", "Davi");
    await ws.conversations.setState(closed.id, "encerrada");
    await say(withBot.id, "Quero saber do frete para Recife", "m1");
    await say(withBot.id, "obrigada", "m2");
    await say(discount.id, "tem 100% de desconto?", "m3");
    await say(human.id, "o pedido 1000 chegou", "m4");

    const ids = async (filters: Parameters<typeof ws.conversations.list>[0]) =>
      (await ws.conversations.list(filters)).map((r) => r.id).sort();

    const open = [human.id, withBot.id, discount.id].sort();
    expect(await ids({})).toEqual(open);
    expect(await ids({ filter: "abertas" })).toEqual(open);
    expect(await ids({ filter: "bot" })).toEqual([withBot.id, discount.id].sort());
    expect(await ids({ filter: "humano" })).toEqual([human.id]);
    expect(await ids({ filter: "encerradas" })).toEqual([closed.id]);
    expect(await ids({ filter: "todas" })).toEqual([...open, closed.id].sort());

    expect(await ids({ q: "ana" })).toEqual([human.id]);
    expect(await ids({ q: "91111" })).toEqual([human.id]);
    // Só a última mensagem conta: "frete" ficou na penúltima.
    expect(await ids({ q: "OBRIGADA" })).toEqual([withBot.id]);
    expect(await ids({ q: "frete" })).toEqual([]);
    // `%` é literal: "100%" não acha "1000".
    expect(await ids({ q: "100%" })).toEqual([discount.id]);
    expect(await ids({ q: "_" })).toEqual([]);

    const [top] = await ws.conversations.list({ q: "ana" });
    expect(top?.contact).toMatchObject({ name: "Ana Lima", phone: "+5511911112222" });
    expect(top?.inbox).toEqual({ id: inbox.id, name: "Site", channel: "widget" });
    expect(top?.lastMessage).toMatchObject({ text: "o pedido 1000 chegou", direction: "in" });
    expect(top?.lastMessage?.createdAt).toBeInstanceOf(Date);
    const [quiet] = await ws.conversations.list({ filter: "encerradas" });
    expect(quiet?.lastMessage).toBeNull();
  });

  it("cursor continua depois do item, sem repetir nem pular", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const inbox = await ws.inboxes.insert({ name: "Site", channel: "widget" });
    const all: string[] = [];
    const same = new Date();
    for (let i = 0; i < 7; i++) {
      const contact = await ws.contacts.upsertByExternalId(inbox.id, `p${i}`, {});
      const c = await ws.conversations.insert({ inboxId: inbox.id, contactId: contact.id });
      // Metade com o mesmo instante: o desempate é o id.
      await ws.conversations.touch(c.id, "contact", i % 2 ? same : new Date(Date.now() + i));
      all.push(c.id);
    }
    const seen: string[] = [];
    let cursor: { at: string; id: string } | undefined;
    for (;;) {
      const page = await ws.conversations.list({ limit: 3, ...(cursor ? { cursor } : {}) });
      seen.push(...page.map((r) => r.id));
      if (page.length < 3) break;
      cursor = page.at(-1)?.cursor;
    }
    expect(seen).toHaveLength(7);
    expect([...seen].sort()).toEqual([...all].sort());
  });

  it("recusa contato de outra caixa ou de outro workspace", async () => {
    const { db, a, b } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { contact } = await seed(ws);
    const other = await ws.inboxes.insert({ name: "Outra", channel: "widget" });
    await expect(
      ws.conversations.insert({ inboxId: other.id, contactId: contact.id }),
    ).rejects.toThrow(/contato/);
    const inboxB = await scoped(db, b.id).inboxes.insert({ name: "B", channel: "widget" });
    await expect(
      scoped(db, b.id).conversations.insert({ inboxId: inboxB.id, contactId: contact.id }),
    ).rejects.toThrow(/contato/);
  });
});

describe("mensagens", () => {
  it("duplicata (caixa, id externo) → null, sem erro", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, conversation } = await seed(ws);
    const input = {
      conversationId: conversation.id,
      inboxId: inbox.id,
      kind: "text" as const,
      text: "oi",
      externalId: "wa-123",
    };
    const first = await ws.messages.insertInbound(input);
    expect(first).toMatchObject({ direction: "in", author: "contact", externalId: "wa-123" });
    expect(await ws.messages.insertInbound(input)).toBeNull();
    expect(await ws.messages.listFor(conversation.id, { limit: 10 })).toHaveLength(1);
  });

  it("o mesmo id externo em outra caixa é outra mensagem; saída sem id externo não colide", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const one = await seed(ws, "x1");
    const two = await seed(ws, "x2");
    const msg = (s: typeof one) => ({
      conversationId: s.conversation.id,
      inboxId: s.inbox.id,
      kind: "text" as const,
      text: "oi",
      externalId: "mesmo-id",
    });
    expect(await ws.messages.insertInbound(msg(one))).not.toBeNull();
    expect(await ws.messages.insertInbound(msg(two))).not.toBeNull();
    const out = {
      conversationId: one.conversation.id,
      inboxId: one.inbox.id,
      author: "bot" as const,
      kind: "text" as const,
      text: "olá",
    };
    const o1 = await ws.messages.insertOutbound(out);
    const o2 = await ws.messages.insertOutbound(out);
    expect(o1).toMatchObject({ direction: "out", sendStatus: "pendente", externalId: null });
    expect(o2.id).not.toBe(o1.id);
  });

  it("listFor pagina do mais novo para o mais antigo e devolve em ordem cronológica", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, conversation } = await seed(ws);
    const texts: string[] = [];
    for (let i = 1; i <= 5; i++) {
      texts.push(`m${i}`);
      await ws.messages.insertInbound({
        conversationId: conversation.id,
        inboxId: inbox.id,
        kind: "text",
        text: `m${i}`,
        externalId: `e${i}`,
      });
    }
    const last = await ws.messages.listFor(conversation.id, { limit: 2 });
    expect(last.map((m) => m.text)).toEqual(["m4", "m5"]);
    const before = await ws.messages.listFor(conversation.id, {
      before: last[0]?.id,
      limit: 2,
    });
    expect(before.map((m) => m.text)).toEqual(["m2", "m3"]);
  });

  it("setSendStatus grava o resultado do envio", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, conversation } = await seed(ws);
    const out = await ws.messages.insertOutbound({
      conversationId: conversation.id,
      inboxId: inbox.id,
      author: "human",
      kind: "text",
      text: "olá",
    });
    expect(
      await ws.messages.setSendStatus(out.id, "erro", { error: "canal fora do ar" }),
    ).toMatchObject({ sendStatus: "erro", sendError: "canal fora do ar" });
    expect(
      await ws.messages.setSendStatus(out.id, "enviada", { externalId: "wa-999" }),
    ).toMatchObject({ sendStatus: "enviada", sendError: null, externalId: "wa-999" });
    // `cancelada`: barrada pelas regras; a coluna é text sem CHECK e aceita o valor novo.
    expect(
      await ws.messages.setSendStatus(out.id, "cancelada", { error: "conversa_com_humano" }),
    ).toMatchObject({ sendStatus: "cancelada", sendError: "conversa_com_humano" });
  });

  it("recusa mensagem com caixa diferente da conversa", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { conversation } = await seed(ws);
    const other = await ws.inboxes.insert({ name: "Outra", channel: "widget" });
    await expect(
      ws.messages.insertInbound({
        conversationId: conversation.id,
        inboxId: other.id,
        kind: "text",
        text: "oi",
        externalId: "z",
      }),
    ).rejects.toThrow(/conversa/);
  });
});

describe("visão do visitante", () => {
  it("findByExternalId acha o contato só na caixa certa", async () => {
    const { db, a, b } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, contact } = await seed(ws, "web:abc");
    expect((await ws.contacts.findByExternalId(inbox.id, "web:abc"))?.id).toBe(contact.id);
    expect(await ws.contacts.findByExternalId(inbox.id, "web:outro")).toBeNull();
    expect(await scoped(db, b.id).contacts.findByExternalId(inbox.id, "web:abc")).toBeNull();
  });

  it("listVisibleToContact mostra entradas e saídas enviadas, só do próprio contato", async () => {
    const { db, a } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const mine = await seed(ws, "v-mine");
    const other = await ws.contacts.upsertByExternalId(mine.inbox.id, "v-other", {});
    const otherConv = await ws.conversations.insert({
      inboxId: mine.inbox.id,
      contactId: other.id,
    });
    const base = { inboxId: mine.inbox.id, kind: "text" as const };
    const inMsg = await ws.messages.insertInbound({
      ...base,
      conversationId: mine.conversation.id,
      text: "oi",
      externalId: "w1",
    });
    await ws.messages.insertInbound({
      ...base,
      conversationId: otherConv.id,
      text: "de outro",
      externalId: "w2",
    });
    const sent = await ws.messages.insertOutbound({
      ...base,
      conversationId: mine.conversation.id,
      author: "bot",
      text: "olá",
    });
    await ws.messages.setSendStatus(sent.id, "enviada", {});
    await ws.messages.insertOutbound({
      ...base,
      conversationId: mine.conversation.id,
      author: "bot",
      text: "pendente",
    });
    const all = await ws.messages.listVisibleToContact(mine.contact.id, { limit: 100 });
    expect(all.map((m) => m.text)).toEqual(["oi", "olá"]);
    const after = await ws.messages.listVisibleToContact(mine.contact.id, {
      after: inMsg?.createdAt,
      limit: 100,
    });
    expect(after.map((m) => m.text)).toEqual(["olá"]);
  });
});

describe("respostas rápidas", () => {
  it("atalho repetido no mesmo workspace → DuplicateShortcutError; em outro workspace pode", async () => {
    const { db, a, b } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const qr = await ws.quickReplies.insert({ shortcut: "oi", title: "Saudação", text: "Olá!" });
    await expect(
      ws.quickReplies.insert({ shortcut: "oi", title: "Outra", text: "Oi" }),
    ).rejects.toBeInstanceOf(DuplicateShortcutError);
    const other = await ws.quickReplies.insert({ shortcut: "tchau", title: "T", text: "Tchau" });
    await expect(ws.quickReplies.update(other.id, { shortcut: "oi" })).rejects.toBeInstanceOf(
      DuplicateShortcutError,
    );
    await expect(
      scoped(db, b.id).quickReplies.insert({ shortcut: "oi", title: "S", text: "Olá" }),
    ).resolves.toMatchObject({ shortcut: "oi" });
    expect((await ws.quickReplies.update(qr.id, { text: "Olá, {{nome}}!" }))?.text).toBe(
      "Olá, {{nome}}!",
    );
    expect((await ws.quickReplies.list()).map((r) => r.shortcut)).toEqual(["oi", "tchau"]);
    expect((await ws.quickReplies.remove(qr.id))?.id).toBe(qr.id);
  });
});

describe("execuções ligadas à conversa", () => {
  it("agent_runs guarda conversation_id e skipped_reason; conversa de outro workspace → erro", async () => {
    const { db, a, b } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { conversation } = await seed(ws);
    const att = await ws.attendants.insert({ name: "Ana" });
    const ver = await ws.attendantVersions.insert({
      attendantId: att.id,
      number: 1,
      config: {},
      createdBy: "u",
    });
    const base = {
      attendantId: att.id,
      attendantVersionId: ver.id,
      providerKind: "fake",
      model: "m",
      durationMs: 1,
      status: "ok" as const,
    };
    const run = await ws.runs.insert({
      ...base,
      conversationId: conversation.id,
      skippedReason: "conversa_com_humano",
    });
    expect(run).toMatchObject({
      conversationId: conversation.id,
      skippedReason: "conversa_com_humano",
    });
    const sb = scoped(db, b.id);
    const foreign = await seed(sb);
    await expect(
      ws.runs.insert({ ...base, conversationId: foreign.conversation.id }),
    ).rejects.toThrow(/conversa/);
    // A coluna está gravada de fato (e com chave estrangeira para conversations).
    const [row] = await db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(row?.conversationId).toBe(conversation.id);
    // Motivo gravado depois (envio barrado na hora de entregar); outro workspace não altera.
    const plain = await ws.runs.insert({ ...base, conversationId: conversation.id });
    expect(await sb.runs.setSkippedReason(plain.id, "x")).toBeNull();
    expect(await ws.runs.setSkippedReason(plain.id, "limite_por_hora")).toMatchObject({
      skippedReason: "limite_por_hora",
    });
  });
});

describe("isolamento entre workspaces em todos os repositórios", () => {
  it("B não lê, não lista, não altera e não usa nada de A", async () => {
    const { db, a, b } = await twoWorkspaces();
    const wa = scoped(db, a.id);
    const wb = scoped(db, b.id);
    const { inbox, contact, conversation } = await seed(wa);
    const msg = await wa.messages.insertInbound({
      conversationId: conversation.id,
      inboxId: inbox.id,
      kind: "text",
      text: "segredo de A",
      externalId: "a1",
    });
    const out = await wa.messages.insertOutbound({
      conversationId: conversation.id,
      inboxId: inbox.id,
      author: "bot",
      kind: "text",
      text: "resposta",
    });
    const qr = await wa.quickReplies.insert({ shortcut: "oi", title: "S", text: "Olá" });
    const media = await wa.media.insert({
      fileKey: "ws-a/arquivo.pdf",
      mediaType: "application/pdf",
      sizeBytes: 10,
      filename: "arquivo.pdf",
    });

    // caixas
    expect(await wb.inboxes.get(inbox.id)).toBeNull();
    expect(await wb.inboxes.list()).toEqual([]);
    expect(await wb.inboxes.update(inbox.id, { name: "X" })).toBeNull();
    // contatos
    expect(await wb.contacts.get(contact.id)).toBeNull();
    expect(await wb.contacts.update(contact.id, { notes: "X" })).toBeNull();
    await expect(wb.contacts.upsertByExternalId(inbox.id, "intruso", {})).rejects.toThrow(/caixa/);
    // conversas
    expect(await wb.conversations.get(conversation.id)).toBeNull();
    expect(await wb.conversations.list({ filter: "todas" })).toEqual([]);
    expect(await wb.conversations.list({ filter: "todas", q: "segredo" })).toEqual([]);
    expect(await wb.conversations.openFor(contact.id)).toBeNull();
    expect(await wb.conversations.setState(conversation.id, "humano")).toBeNull();
    expect(await wb.conversations.touch(conversation.id, "human")).toBeNull();
    // mensagens
    expect(await wb.messages.listFor(conversation.id, { limit: 10 })).toEqual([]);
    expect(await wb.messages.setSendStatus(out.id, "enviada")).toBeNull();
    await expect(
      wb.messages.insertInbound({
        conversationId: conversation.id,
        inboxId: inbox.id,
        kind: "text",
        text: "x",
        externalId: "b1",
      }),
    ).rejects.toThrow(/conversa/);
    await expect(
      wb.messages.insertOutbound({
        conversationId: conversation.id,
        inboxId: inbox.id,
        author: "human",
        kind: "text",
        text: "x",
      }),
    ).rejects.toThrow(/conversa/);
    // B não usa mídia de A numa mensagem própria
    const own = await seed(wb);
    await expect(
      wb.messages.insertOutbound({
        conversationId: own.conversation.id,
        inboxId: own.inbox.id,
        author: "human",
        kind: "document",
        text: "",
        mediaId: media.id,
      }),
    ).rejects.toThrow(/mídia/);
    // respostas rápidas
    expect(await wb.quickReplies.list()).toEqual([]);
    expect(await wb.quickReplies.update(qr.id, { text: "X" })).toBeNull();
    expect(await wb.quickReplies.remove(qr.id)).toBeNull();
    // mídia
    expect(await wb.media.get(media.id)).toBeNull();
    expect(await wb.media.get(newId())).toBeNull();

    // Nada mudou para A.
    expect((await wa.inboxes.get(inbox.id))?.name).toBe("Site");
    expect((await wa.contacts.get(contact.id))?.notes).toBe("");
    expect((await wa.conversations.get(conversation.id))?.state).toBe("bot");
    expect((await wa.messages.listFor(conversation.id, { limit: 10 })).map((m) => m.id)).toEqual([
      msg?.id,
      out.id,
    ]);
    expect((await wa.quickReplies.list()).map((r) => r.id)).toEqual([qr.id]);
    expect(await wa.media.get(media.id)).toMatchObject({ sizeBytes: 10 });
  });
});

describe("mensagens: id externo gravado antes do envio", () => {
  it("setExternalId grava o id; findByExternalId acha; repetido ou de outro workspace → null", async () => {
    const { db, a, b } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, conversation } = await seed(ws);
    const one = await ws.messages.insertOutbound({
      conversationId: conversation.id,
      inboxId: inbox.id,
      author: "bot",
      kind: "text",
      text: "um",
    });
    const two = await ws.messages.insertOutbound({
      conversationId: conversation.id,
      inboxId: inbox.id,
      author: "bot",
      kind: "text",
      text: "dois",
    });
    expect(await ws.messages.setExternalId(one.id, "WA-1")).toMatchObject({ externalId: "WA-1" });
    expect((await ws.messages.findByExternalId(inbox.id, "WA-1"))?.id).toBe(one.id);
    expect(await ws.messages.setExternalId(two.id, "WA-1")).toBeNull();
    expect(await scoped(db, b.id).messages.setExternalId(two.id, "WA-2")).toBeNull();
    expect(await ws.messages.findByExternalId(inbox.id, "WA-2")).toBeNull();
  });

  it("setExternalId com texto: a resposta dividida fica só com a 1ª parte; outro workspace não muda", async () => {
    const { db, a, b } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, conversation } = await seed(ws);
    const msg = await ws.messages.insertOutbound({
      conversationId: conversation.id,
      inboxId: inbox.id,
      author: "bot",
      kind: "text",
      text: "parte um\n\nparte dois",
    });
    expect(await scoped(db, b.id).messages.setExternalId(msg.id, "WA-9", { text: "x" })).toBeNull();
    expect(await ws.messages.setExternalId(msg.id, "WA-9", { text: "parte um" })).toMatchObject({
      externalId: "WA-9",
      text: "parte um",
      sendStatus: "pendente",
    });
    expect((await ws.messages.get(msg.id))?.text).toBe("parte um");
  });
});

describe("mensagens: ordem de envio na conversa", () => {
  it("olderSendable acha a mais antiga ainda por sair; enviada, antiga demais ou de outro workspace não conta", async () => {
    const { db, a, b } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, conversation } = await seed(ws);
    const out = (text: string) =>
      ws.messages.insertOutbound({
        conversationId: conversation.id,
        inboxId: inbox.id,
        author: "bot",
        kind: "text",
        text,
      });
    const one = await out("um");
    const two = await out("dois");
    const three = await out("três");
    const since = new Date(one.createdAt.getTime() - 60_000);
    expect(await ws.messages.olderSendable(conversation.id, one.id, since)).toBeNull();
    expect(await ws.messages.olderSendable(conversation.id, three.id, since)).toMatchObject({
      id: one.id,
      sendStatus: "pendente",
    });
    expect(
      await scoped(db, b.id).messages.olderSendable(conversation.id, three.id, since),
    ).toBeNull();
    await ws.messages.setSendStatus(one.id, "enviada");
    await ws.messages.setSendStatus(two.id, "aguardando_limite");
    expect(await ws.messages.olderSendable(conversation.id, three.id, since)).toMatchObject({
      id: two.id,
      sendStatus: "aguardando_limite",
    });
    await ws.messages.setSendStatus(two.id, "erro", { error: "x" });
    expect(await ws.messages.olderSendable(conversation.id, three.id, since)).toBeNull();
    await ws.messages.setSendStatus(two.id, "pendente");
    const later = new Date(two.createdAt.getTime() + 1);
    expect(await ws.messages.olderSendable(conversation.id, three.id, later)).toBeNull();
  });
});

describe("contatos: LID que ganha número", () => {
  it("rekey troca o id externo do mesmo contato; se o do número já existe, devolve esse", async () => {
    const { db, a, b } = await twoWorkspaces();
    const ws = scoped(db, a.id);
    const { inbox, contact } = await seed(ws, "123@lid");
    const moved = await ws.contacts.rekey(inbox.id, "123@lid", "+5511900000001", {
      phone: "+5511900000001",
    });
    expect(moved).toMatchObject({ id: contact.id, externalId: "+5511900000001" });
    expect(moved?.phone).toBe("+5511900000001");

    const other = await ws.contacts.upsertByExternalId(inbox.id, "456@lid", {});
    const target = await ws.contacts.upsertByExternalId(inbox.id, "+5511900000002", {});
    expect((await ws.contacts.rekey(inbox.id, "456@lid", "+5511900000002"))?.id).toBe(target.id);
    expect((await ws.contacts.findByExternalId(inbox.id, "456@lid"))?.id).toBe(other.id);

    // Outro workspace não mexe no contato deste.
    expect(await scoped(db, b.id).contacts.rekey(inbox.id, "+5511900000001", "x@lid")).toBeNull();
    expect((await ws.contacts.get(contact.id))?.externalId).toBe("+5511900000001");
  });
});
