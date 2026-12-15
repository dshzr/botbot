import { Writable } from "node:stream";
import { scoped } from "@botbot/db";
import { useTestDb } from "@botbot/db/testing";
import type { FileStore } from "@botbot/files";
import type { BotbotEvent } from "@botbot/queue";
import type { BaileysEventMap, WAMessage } from "baileys";
import { pino } from "pino";
import { beforeEach, describe, expect, it } from "vitest";
import { handleContacts } from "../src/address-book.ts";
import { usePostgresAuthState } from "../src/auth-state.ts";
import { handleUpsert, type InboundDeps, UNSUPPORTED_ATTACHMENT } from "../src/inbound.ts";
import { resolveContactId } from "../src/lid.ts";
import { makeWhatsappInbox, testKeys } from "./helpers.ts";

const t = useTestDb();
const keys = testKeys();
const NOW = new Date("2026-12-14T12:00:00Z");
const PN = "5511988887777";
const PN_JID = `${PN}@s.whatsapp.net`;
const E164 = `+${PN}`;
const SECRET = "segredo-do-contato";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const OGG = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3]);

type Env = {
  deps: InboundDeps;
  added: unknown[];
  outbound: unknown[];
  removed: number;
  downloads: number;
  stored: Map<string, { bytes: Uint8Array; mediaType: string }>;
  events: BotbotEvent[];
  logs: string[];
  download: (msg: WAMessage) => Promise<Uint8Array>;
};

let env: Env;

function setup(): Env {
  const e = {
    added: [] as unknown[],
    outbound: [] as unknown[],
    removed: 0,
    downloads: 0,
    stored: new Map<string, { bytes: Uint8Array; mediaType: string }>(),
    events: [] as BotbotEvent[],
    logs: [] as string[],
    download: async (_msg: WAMessage): Promise<Uint8Array> => JPEG,
  } as Env;
  const files: FileStore = {
    put: async (key, bytes, mediaType) => {
      e.stored.set(key, { bytes, mediaType });
    },
    get: async (key) => {
      const f = e.stored.get(key);
      if (!f) throw new Error("não existe");
      return f.bytes;
    },
    delete: async (key) => {
      e.stored.delete(key);
    },
  };
  const sink = new Writable({
    write(chunk, _enc, done) {
      e.logs.push(String(chunk));
      done();
    },
  });
  e.deps = {
    db: t.db(),
    keys,
    valkey: {
      publish: async (_ch: string, raw: string) => {
        e.events.push(JSON.parse(raw) as BotbotEvent);
        return 1;
      },
    } as never,
    eventsChannel: "teste:events",
    log: pino({ level: "debug" }, sink),
    now: () => NOW,
    queues: {
      inbound: {
        add: async (_name: string, data: unknown) => {
          e.added.push(data);
          return { id: `job-${e.added.length}` };
        },
        getDeduplicationJobId: async () => (e.added.length > 0 ? "job-1" : null),
        getJob: async () => ({
          getState: async () => "delayed",
          remove: async () => {
            e.removed += 1;
          },
        }),
      } as never,
      outbound: {
        add: async (_name: string, data: unknown) => {
          e.outbound.push(data);
          return { id: "out" };
        },
      } as never,
    },
    files,
    downloadMedia: async (msg) => {
      e.downloads += 1;
      return e.download(msg);
    },
  };
  return e;
}

beforeEach(() => {
  env = setup();
});

/** Caixa WhatsApp ativa com o bot atendendo (o helper da Task 1 cria em modo humano). */
async function botInbox(config: Record<string, unknown> = {}) {
  const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
  const s = scoped(t.db(), workspaceId);
  await s.inboxes.update(inbox.id, { mode: "bot" });
  if (Object.keys(config).length > 0) await s.inboxes.mergeConfig(inbox.id, config);
  return { workspaceId, inboxId: inbox.id, s };
}

let seq = 0;
function msg(
  content: WAMessage["message"],
  opts: {
    jid?: string;
    alt?: string;
    fromMe?: boolean;
    id?: string;
    ageMin?: number;
    pushName?: string;
  } = {},
): WAMessage {
  seq += 1;
  return {
    key: {
      remoteJid: opts.jid ?? PN_JID,
      fromMe: opts.fromMe ?? false,
      id: opts.id ?? `MSG${seq}`,
      ...(opts.alt ? { remoteJidAlt: opts.alt } : {}),
    },
    message: content,
    messageTimestamp: Math.floor((NOW.getTime() - (opts.ageMin ?? 0) * 60_000) / 1000),
    pushName: opts.pushName ?? "Maria",
  } as WAMessage;
}

const text = (body: string, opts?: Parameters<typeof msg>[1]) => msg({ conversation: body }, opts);

function upsert(
  messages: WAMessage[],
  type: "notify" | "append" = "notify",
): BaileysEventMap["messages.upsert"] {
  return { messages, type };
}

async function snapshot(workspaceId: string, inboxId: string) {
  const db = t.db();
  const s = scoped(db, workspaceId);
  const list = await s.conversations.list({ inboxId } as never);
  const items = (list as { items?: unknown[] }).items ?? (list as unknown[]);
  const conversations = await Promise.all(
    (items as { id: string }[]).map(async (c) => {
      const conv = await s.conversations.get(c.id);
      const msgs = await s.messages.listFor(c.id, { limit: 200 });
      const contact = conv ? await s.contacts.get(conv.contactId) : null;
      return { conv, msgs: (msgs as { items?: unknown[] }).items ?? msgs, contact };
    }),
  );
  return conversations as {
    conv: {
      id: string;
      state: string;
      handoffReason: string | null;
      contactId: string;
    } | null;
    msgs: {
      direction: string;
      author: string;
      kind: string;
      text: string;
      mediaId: string | null;
      externalId: string | null;
      sendStatus: string | null;
    }[];
    contact: { externalId: string; phone: string | null; name: string | null } | null;
  }[];
}

describe("handleUpsert — mensagens do contato", () => {
  it("texto de contato → grava uma mensagem e agenda um turno", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("oi, tudo bem?")]));

    const [only, ...rest] = await snapshot(workspaceId, inboxId);
    expect(rest).toHaveLength(0);
    expect(only?.conv?.state).toBe("bot");
    expect(only?.contact).toMatchObject({ externalId: E164, phone: E164, name: "Maria" });
    expect(only?.msgs).toHaveLength(1);
    expect(only?.msgs[0]).toMatchObject({
      direction: "in",
      author: "contact",
      kind: "text",
      text: "oi, tudo bem?",
    });
    expect(env.added).toHaveLength(1);
  });

  it("texto longo (extendedTextMessage) e mensagem temporária também entram", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        msg({ extendedTextMessage: { text: "com link https://x.y" } }),
        msg({ ephemeralMessage: { message: { conversation: "some depois" } } }),
      ]),
    );
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs.map((m) => m.text)).toEqual(["com link https://x.y", "some depois"]);
  });

  it("a mesma mensagem duas vezes → grava uma vez só", async () => {
    const { workspaceId, inboxId } = await botInbox();
    const m = text("oi", { id: "REPETIDA" });
    await handleUpsert(env.deps, inboxId, upsert([m]));
    await handleUpsert(env.deps, inboxId, upsert([m]));
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs).toHaveLength(1);
  });

  it("grupo, status, transmissão, canal, reação, edição, enquete e protocolo → nada", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        text("no grupo", { jid: "120363000000000000@g.us" }),
        text("status", { jid: "status@broadcast" }),
        text("lista", { jid: "1234567890@broadcast" }),
        text("canal", { jid: "120363000000000001@newsletter" }),
        msg({ reactionMessage: { text: "👍", key: { id: "X", remoteJid: PN_JID } } }),
        msg({
          protocolMessage: {
            type: 14,
            key: { id: "X", remoteJid: PN_JID },
            editedMessage: { conversation: "editada" },
          },
        }),
        msg({
          editedMessage: {
            message: {
              protocolMessage: { type: 14, editedMessage: { conversation: "editada 2" } },
            },
          },
        }),
        msg({ editedMessage: { message: { conversation: "editada 3" } } }),
        msg({ pollCreationMessageV3: { name: "Enquete?", options: [{ optionName: "a" }] } }),
        msg({ pollUpdateMessage: { pollCreationMessageKey: { id: "P" } } }),
        msg({ protocolMessage: { type: 0, key: { id: "X" } } }),
        msg({ senderKeyDistributionMessage: { groupId: "g" } }),
        { ...msg(undefined), messageStubType: 1 } as WAMessage,
      ]),
    );
    expect(await snapshot(workspaceId, inboxId)).toHaveLength(0);
    expect(env.added).toHaveLength(0);
    expect(env.events).toHaveLength(0);
  });
});

describe("handleUpsert — mensagens atrasadas", () => {
  it("20 minutos atrás com limite 15 → gravada e conversa humano, sem turno nem aviso", async () => {
    const { workspaceId, inboxId } = await botInbox({ staleReplyMinutes: 15 });
    await handleUpsert(env.deps, inboxId, upsert([text("tem alguém?", { ageMin: 20 })]));

    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs).toHaveLength(1);
    expect(only?.conv).toMatchObject({ state: "humano", handoffReason: "mensagem_atrasada" });
    expect(env.added).toHaveLength(0);
    expect(env.outbound).toHaveLength(0);
  });

  it("atrasada fora do horário de atendimento → nem o aviso de fora do horário sai", async () => {
    const { inboxId, s } = await botInbox();
    // Hoje (segunda) está fechado: só atende domingo.
    await s.inboxes.update(inboxId, {
      schedule: { days: { 0: [{ start: "08:00", end: "18:00" }] } },
      outOfHoursMessage: "Voltamos amanhã.",
    } as never);
    await handleUpsert(env.deps, inboxId, upsert([text("velha", { ageMin: 30 })], "append"));
    expect(env.outbound).toHaveLength(0);
    // Controle: a próxima mensagem (em dia, conversa já com humano) recebe o aviso.
    await handleUpsert(env.deps, inboxId, upsert([text("e aí?")]));
    expect(env.outbound).toHaveLength(1);
  });

  it("sem limite configurado vale o padrão de 15 minutos", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("velha", { ageMin: 16 })]));
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.conv?.state).toBe("humano");
  });

  it("serviço religado com acúmulo: só as de até 15 min geram turno; a velha vai para humano", async () => {
    const { workspaceId, inboxId } = await botInbox({ staleReplyMinutes: 15 });
    // O Baileys entrega o que chegou com o serviço fora como `append` (atributo offline).
    await handleUpsert(
      env.deps,
      inboxId,
      upsert(
        [
          text("antiga", { jid: "5511900000001@s.whatsapp.net", ageMin: 40 }),
          text("recente", { jid: "5511900000002@s.whatsapp.net", ageMin: 5 }),
        ],
        "append",
      ),
    );
    const all = await snapshot(workspaceId, inboxId);
    const byPhone = Object.fromEntries(all.map((c) => [c.contact?.phone, c.conv?.state]));
    expect(byPhone).toEqual({ "+5511900000001": "humano", "+5511900000002": "bot" });
    expect(env.added).toHaveLength(1);
  });

  it("mensagem atrasada numa conversa do bot com turno pendente → passa para humano e cancela o turno", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("oi")]));
    expect(env.added).toHaveLength(1);
    await handleUpsert(env.deps, inboxId, upsert([text("ficou presa", { ageMin: 30 })], "append"));
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.conv?.state).toBe("humano");
    expect(env.added).toHaveLength(1);
    expect(env.removed).toBe(1);
  });
});

describe("handleUpsert — respostas pelo celular", () => {
  it("fromMe com id gravado pelo Botbot antes do envio → nada", async () => {
    const { workspaceId, inboxId, s } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("oi")]));
    const [first] = await snapshot(workspaceId, inboxId);
    if (!first?.conv) throw new Error("sem conversa");
    // O envio (Task 3) grava a mensagem com o id antes de mandar: o eco não vira resposta humana.
    const reply = await s.messages.insertOutbound({
      conversationId: first.conv.id,
      inboxId,
      author: "bot",
      kind: "text",
      text: "Olá!",
    });
    await s.messages.setExternalId(reply.id, "BOTBOT-1");

    await handleUpsert(
      env.deps,
      inboxId,
      upsert([text("Olá!", { fromMe: true, id: "BOTBOT-1" })], "append"),
    );
    const [after] = await snapshot(workspaceId, inboxId);
    expect(after?.msgs).toHaveLength(2);
    expect(after?.conv?.state).toBe("bot");
    expect(env.removed).toBe(0);
  });

  it("eco de anexo mandado pelo Botbot → nem baixa de novo", async () => {
    const { workspaceId, inboxId, s } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("oi")]));
    const [first] = await snapshot(workspaceId, inboxId);
    if (!first?.conv) throw new Error("sem conversa");
    const sent = await s.messages.insertOutbound({
      conversationId: first.conv.id,
      inboxId,
      author: "human",
      kind: "text",
      text: "foto",
    });
    await s.messages.setExternalId(sent.id, "BOTBOT-IMG");
    await handleUpsert(
      env.deps,
      inboxId,
      upsert(
        [
          msg(
            { imageMessage: { mimetype: "image/jpeg", fileLength: JPEG.length } },
            { fromMe: true, id: "BOTBOT-IMG" },
          ),
        ],
        "append",
      ),
    );
    expect(env.downloads).toBe(0);
    expect(env.stored.size).toBe(0);
  });

  it("fromMe desconhecido → mensagem humana, conversa humano e turno pendente cancelado", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("quero falar com alguém")]));
    expect(env.added).toHaveLength(1);

    await handleUpsert(
      env.deps,
      inboxId,
      upsert([text("Oi Maria, é o João aqui", { fromMe: true, id: "DO-CELULAR" })]),
    );
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.conv).toMatchObject({ state: "humano", handoffReason: "resposta_pelo_celular" });
    expect(only?.msgs.at(-1)).toMatchObject({
      direction: "out",
      author: "human",
      text: "Oi Maria, é o João aqui",
      externalId: "DO-CELULAR",
      sendStatus: "enviada",
    });
    expect(env.removed).toBe(1);
    expect(env.added).toHaveLength(1);
    expect(env.events.map((e) => e.type)).toContain("conversation.state");
  });

  it("fromMe desconhecido sem conversa aberta → a conversa já nasce humano", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("Bom dia!", { fromMe: true, id: "C1" })]));
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.conv?.state).toBe("humano");
    expect(only?.contact?.externalId).toBe(E164);
    expect(only?.msgs).toEqual([expect.objectContaining({ author: "human", direction: "out" })]);
    expect(env.added).toHaveLength(0);
  });

  it("depois da resposta pelo celular, nova mensagem do contato não gera turno", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("Bom dia!", { fromMe: true, id: "C2" })]));
    await handleUpsert(env.deps, inboxId, upsert([text("obrigada")]));
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs).toHaveLength(2);
    expect(env.added).toHaveLength(0);
  });
});

describe("handleUpsert — público do bot", () => {
  it("fora_dos_contatos com contato salvo na agenda → conversa humano, sem turno", async () => {
    const { workspaceId, inboxId } = await botInbox({ audience: "fora_dos_contatos" });
    await handleContacts(env.deps, inboxId, [{ id: PN_JID, name: "Maria da Agenda" }]);
    await handleUpsert(env.deps, inboxId, upsert([text("oi")]));
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs).toHaveLength(1);
    expect(only?.conv).toMatchObject({ state: "humano", handoffReason: "fora_do_publico" });
    expect(env.added).toHaveLength(0);
    expect(env.outbound).toHaveLength(0);
  });

  it("fora_dos_contatos com quem não está na agenda → bot atende", async () => {
    const { workspaceId, inboxId } = await botInbox({ audience: "fora_dos_contatos" });
    await handleContacts(env.deps, inboxId, [
      { id: "5511911112222@s.whatsapp.net", name: "Outra Pessoa" },
      // Só o nome de perfil (notify) não é contato salvo.
      { id: PN_JID, notify: "Maria" },
    ]);
    await handleUpsert(env.deps, inboxId, upsert([text("oi")]));
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.conv?.state).toBe("bot");
    expect(env.added).toHaveLength(1);
  });

  it("lista: número fora da lista → humano; número da lista → bot", async () => {
    const { workspaceId, inboxId } = await botInbox({
      audience: "lista",
      allowList: ["+55 11 90000-0003"],
    });
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        text("fora", { jid: "5511900000004@s.whatsapp.net" }),
        text("dentro", { jid: "5511900000003@s.whatsapp.net" }),
      ]),
    );
    const all = await snapshot(workspaceId, inboxId);
    const byPhone = Object.fromEntries(all.map((c) => [c.contact?.phone, c.conv?.state]));
    expect(byPhone).toEqual({ "+5511900000004": "humano", "+5511900000003": "bot" });
    expect(env.added).toHaveLength(1);
  });

  it("número bloqueado → grava, nunca responde, nem se estiver na lista ou voltar para o bot", async () => {
    const { workspaceId, inboxId, s } = await botInbox({
      audience: "lista",
      allowList: [E164],
      blockList: ["+55 (11) 98888-7777"],
    });
    await handleUpsert(env.deps, inboxId, upsert([text("oi")]));
    const [first] = await snapshot(workspaceId, inboxId);
    expect(first?.conv).toMatchObject({ state: "humano", handoffReason: "fora_do_publico" });
    if (!first?.conv) throw new Error("sem conversa");

    // Alguém devolve para o bot pelo painel: a próxima mensagem do bloqueado volta para humano.
    await s.conversations.setState(first.conv.id, "bot");
    await handleUpsert(env.deps, inboxId, upsert([text("e aí?")]));
    const [after] = await snapshot(workspaceId, inboxId);
    expect(after?.conv?.state).toBe("humano");
    expect(after?.msgs).toHaveLength(2);
    expect(env.added).toHaveLength(0);
    expect(env.outbound).toHaveLength(0);
  });
});

describe("LID ↔ número", () => {
  async function storeMapping(workspaceId: string, inboxId: string, lid: string, pn: string) {
    const auth = await usePostgresAuthState({ db: t.db(), keys, workspaceId }, inboxId);
    await auth.state.keys.set({ "lid-mapping": { [pn]: lid, [`${lid}_reverse`]: pn } });
  }

  it("resolveContactId: número é o id; LID sem mapeamento fica LID; com mapeamento vira número", async () => {
    const { workspaceId, inboxId } = await botInbox();
    expect(await resolveContactId(env.deps, inboxId, `${PN}:12@s.whatsapp.net`)).toEqual({
      externalId: E164,
      phone: E164,
    });
    expect(await resolveContactId(env.deps, inboxId, "98765432101234:3@lid")).toEqual({
      externalId: "98765432101234@lid",
      phone: null,
    });
    await storeMapping(workspaceId, inboxId, "98765432101234", PN);
    expect(await resolveContactId(env.deps, inboxId, "98765432101234@lid")).toEqual({
      externalId: E164,
      phone: E164,
    });
  });

  it("LID primeiro e depois o número → um contato só (atualizado, não duplicado)", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("oi", { jid: "98765432101234@lid" })]));
    const [before] = await snapshot(workspaceId, inboxId);
    expect(before?.contact).toMatchObject({ externalId: "98765432101234@lid", phone: null });

    await storeMapping(workspaceId, inboxId, "98765432101234", PN);
    await handleUpsert(env.deps, inboxId, upsert([text("de novo", { jid: PN_JID })]));

    const all = await snapshot(workspaceId, inboxId);
    expect(all).toHaveLength(1);
    expect(all[0]?.contact).toMatchObject({ externalId: E164, phone: E164 });
    expect(all[0]?.conv?.contactId).toBe(before?.conv?.contactId);
    expect(all[0]?.msgs).toHaveLength(2);
  });

  it("LID com o número no remoteJidAlt → contato pelo número, e o LID antigo é atualizado", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(env.deps, inboxId, upsert([text("1", { jid: "11122233344455@lid" })]));
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([text("2", { jid: "11122233344455@lid", alt: "5511977776666@s.whatsapp.net" })]),
    );
    const all = await snapshot(workspaceId, inboxId);
    expect(all).toHaveLength(1);
    expect(all[0]?.contact).toMatchObject({
      externalId: "+5511977776666",
      phone: "+5511977776666",
    });
    expect(all[0]?.msgs).toHaveLength(2);
  });
});

describe("handleUpsert — mídia", () => {
  it("imagem com legenda → mídia no FileStore e texto = legenda", async () => {
    const { workspaceId, inboxId, s } = await botInbox();
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        msg({
          imageMessage: {
            caption: "segue a foto",
            mimetype: "image/jpeg",
            fileLength: JPEG.length,
          },
        }),
      ]),
    );
    const [only] = await snapshot(workspaceId, inboxId);
    const m = only?.msgs[0];
    expect(m).toMatchObject({ kind: "image", text: "segue a foto" });
    expect(m?.mediaId).toBeTruthy();
    const media = await s.media.get(m?.mediaId ?? "");
    expect(media).toMatchObject({ mediaType: "image/jpeg", sizeBytes: JPEG.length });
    expect(env.stored.get(media?.fileKey ?? "")?.bytes).toEqual(JPEG);
    expect(media?.fileKey.startsWith(`${workspaceId}/`)).toBe(true);
    expect(env.added).toHaveLength(1);
  });

  it("documento PDF com legenda e áudio de voz → baixados, com o tipo certo", async () => {
    const { workspaceId, inboxId } = await botInbox();
    const pdf = new TextEncoder().encode("%PDF-1.7 teste");
    env.download = async (m) => (m.message?.audioMessage ? OGG : pdf);
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        msg({
          documentWithCaptionMessage: {
            message: {
              documentMessage: {
                caption: "o orçamento",
                mimetype: "application/pdf",
                fileName: "orcamento.pdf",
                fileLength: pdf.length,
              },
            },
          },
        }),
        msg({ audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true, fileLength: 7 } }),
      ]),
    );
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs.map((m) => [m.kind, m.text, Boolean(m.mediaId)])).toEqual([
      ["document", "o orçamento", true],
      ["audio", "", true],
    ]);
    expect(env.stored.size).toBe(2);
  });

  it("acima de 10 MB → grava '[anexo não suportado]' sem baixar", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        msg({
          imageMessage: {
            caption: "grandona",
            mimetype: "image/jpeg",
            fileLength: 11 * 1024 * 1024,
          },
        }),
      ]),
    );
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs[0]).toMatchObject({
      kind: "text",
      text: UNSUPPORTED_ATTACHMENT,
      mediaId: null,
    });
    expect(env.downloads).toBe(0);
    expect(env.stored.size).toBe(0);
  });

  it("tipo fora da lista (vídeo, figurinha, localização) → '[anexo não suportado]' sem baixar", async () => {
    const { workspaceId, inboxId } = await botInbox();
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        msg({ videoMessage: { mimetype: "video/mp4", fileLength: 100, caption: "vídeo" } }),
        msg({ stickerMessage: { mimetype: "image/webp", fileLength: 100 } }),
        msg({ locationMessage: { degreesLatitude: 1, degreesLongitude: 2 } }),
        msg({
          documentMessage: { mimetype: "application/zip", fileName: "a.zip", fileLength: 10 },
        }),
      ]),
    );
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs.map((m) => m.text)).toEqual(Array(4).fill(UNSUPPORTED_ATTACHMENT));
    expect(env.downloads).toBe(0);
  });

  it("bytes que não batem com o tipo, ou maiores que 10 MB depois de baixar → '[anexo não suportado]'", async () => {
    const { workspaceId, inboxId } = await botInbox();
    let call = 0;
    env.download = async () => {
      call += 1;
      return call === 1 ? new Uint8Array([1, 2, 3, 4]) : new Uint8Array(10 * 1024 * 1024 + 1);
    };
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        msg({ imageMessage: { mimetype: "image/png", fileLength: 4 } }),
        msg({ audioMessage: { mimetype: "audio/ogg", fileLength: 10 } }),
      ]),
    );
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs.map((m) => m.text)).toEqual([UNSUPPORTED_ATTACHMENT, UNSUPPORTED_ATTACHMENT]);
    expect(env.stored.size).toBe(0);
  });

  it("falha ao baixar → a mensagem entra mesmo assim, com '[anexo não suportado]'", async () => {
    const { workspaceId, inboxId } = await botInbox();
    env.download = async () => {
      throw new Error(`falhou ${SECRET}`);
    };
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([msg({ imageMessage: { caption: SECRET, mimetype: "image/jpeg", fileLength: 9 } })]),
    );
    const [only] = await snapshot(workspaceId, inboxId);
    expect(only?.msgs[0]).toMatchObject({ text: SECRET, kind: "text", mediaId: null });
  });
});

describe("handleUpsert — logs", () => {
  it("nada do texto ou da mídia do contato vai para o log", async () => {
    const { inboxId } = await botInbox();
    env.download = async () => {
      throw new Error(`falhou ${SECRET}`);
    };
    await handleUpsert(
      env.deps,
      inboxId,
      upsert([
        text(SECRET),
        text(SECRET, { fromMe: true }),
        text(SECRET, { ageMin: 60 }),
        msg({ imageMessage: { caption: SECRET, mimetype: "image/jpeg", fileLength: 9 } }),
        text(SECRET, { jid: "120363000000000000@g.us" }),
      ]),
    );
    expect(env.logs.length).toBeGreaterThan(0);
    expect(env.logs.join("\n")).not.toContain(SECRET);
    expect(env.logs.join("\n")).not.toContain("Maria");
  });

  it("caixa que não é whatsapp_qr ativa → ignora sem gravar", async () => {
    const { workspaceId, inboxId, s } = await botInbox();
    await s.inboxes.update(inboxId, { status: "encerrada" } as never);
    await handleUpsert(env.deps, inboxId, upsert([text("oi")]));
    expect(await snapshot(workspaceId, inboxId)).toHaveLength(0);
  });
});
