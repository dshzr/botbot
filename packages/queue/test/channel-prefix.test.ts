import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import {
  type BotbotEvent,
  createValkey,
  eventsChannel,
  publishEvent,
  publishWhatsappCommand,
  subscribeEvents,
  subscribeWhatsappCommands,
  valkeyEnvPrefix,
  type WhatsappCommand,
  whatsappCommandsChannel,
} from "../src/index.ts";

function valkeyUrl(): string {
  if (!process.env.VALKEY_URL) {
    try {
      process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
    } catch {
      // sem .env: segue com o ambiente
    }
  }
  const url = process.env.VALKEY_URL;
  if (!url) throw new Error("VALKEY_URL não definida (rode `pnpm db:up` e confira o .env)");
  return url;
}

/** Mesmo servidor, outro banco lógico (13 e 14: fora do dev, da pilha do QR (12) e do E2E (15)). */
function urlWithDb(db: number): string {
  const u = new URL(valkeyUrl());
  u.pathname = `/${db}`;
  return u.toString();
}

describe("valkeyEnvPrefix", () => {
  it("usa o número do banco da VALKEY_URL", () => {
    expect(valkeyEnvPrefix("redis://:p@localhost:6390/12")).toBe("db12");
    expect(valkeyEnvPrefix("redis://localhost:6390/0")).toBe("db0");
    expect(valkeyEnvPrefix("rediss://u:p@host:6380/15")).toBe("db15");
  });

  it("sem banco na URL é o banco 0", () => {
    expect(valkeyEnvPrefix("redis://localhost:6390")).toBe("db0");
    expect(valkeyEnvPrefix("redis://localhost:6390/")).toBe("db0");
  });

  it("VALKEY_CHANNEL_PREFIX sobrescreve (o `:` final é opcional)", () => {
    expect(valkeyEnvPrefix("redis://localhost/12", "qr")).toBe("qr");
    expect(valkeyEnvPrefix("redis://localhost/12", "staging:a:")).toBe("staging:a");
    expect(valkeyEnvPrefix("redis://localhost/12", "  ")).toBe("db12");
    expect(valkeyEnvPrefix("redis://localhost/12", "")).toBe("db12");
  });

  it("recusa prefixo com espaço ou curinga e banco inválido", () => {
    expect(() => valkeyEnvPrefix("redis://localhost/1", "a b")).toThrow(/VALKEY_CHANNEL_PREFIX/);
    expect(() => valkeyEnvPrefix("redis://localhost/1", "db*")).toThrow(/VALKEY_CHANNEL_PREFIX/);
    expect(() => valkeyEnvPrefix("redis://localhost/x")).toThrow(/banco/);
  });

  it("os canais ficam com o prefixo de ambiente", () => {
    expect(eventsChannel("db12")).toBe("db12:events");
    expect(whatsappCommandsChannel("db12")).toBe("db12:whatsapp:commands");
  });
});

describe("pub/sub isolado por ambiente (Valkey de verdade)", () => {
  const conns: Redis[] = [];
  const closers: Array<{ close(): Promise<void> }> = [];
  afterAll(async () => {
    for (const c of closers) await c.close().catch(() => {});
    for (const c of conns) await c.quit().catch(() => c.disconnect());
  });

  /** Uma "instância": conexão no seu banco e prefixo derivado da própria URL, como nos serviços. */
  function instance(db: number) {
    const url = urlWithDb(db);
    const valkey = createValkey(url);
    conns.push(valkey);
    return { valkey, prefix: valkeyEnvPrefix(url) };
  }

  const waitFor = async (check: () => boolean, ms = 2000) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  };

  it("duas instâncias em bancos diferentes não recebem os eventos uma da outra", async () => {
    const a = instance(13);
    const b = instance(14);
    expect(a.prefix).toBe("db13");
    expect(b.prefix).toBe("db14");
    const run = randomUUID();
    const gotA: BotbotEvent[] = [];
    const gotB: BotbotEvent[] = [];
    const mine = (e: BotbotEvent) => e.payload.run === run;
    closers.push(
      await subscribeEvents(
        a.valkey,
        (e) => void (mine(e) && gotA.push(e)),
        eventsChannel(a.prefix),
      ),
      await subscribeEvents(
        b.valkey,
        (e) => void (mine(e) && gotB.push(e)),
        eventsChannel(b.prefix),
      ),
    );

    const ws = randomUUID();
    await publishEvent(
      a.valkey,
      { type: "inbox.updated", workspaceId: ws, payload: { run, from: "a" } },
      eventsChannel(a.prefix),
    );
    await publishEvent(
      b.valkey,
      { type: "inbox.updated", workspaceId: ws, payload: { run, from: "b" } },
      eventsChannel(b.prefix),
    );
    await waitFor(() => gotA.length >= 1 && gotB.length >= 1);
    // Folga para um evento cruzado (que não deve chegar) aparecer.
    await new Promise((r) => setTimeout(r, 200));

    expect(gotA.map((e) => e.payload.from)).toEqual(["a"]);
    expect(gotB.map((e) => e.payload.from)).toEqual(["b"]);
  });

  it("comandos do WhatsApp também não cruzam de ambiente", async () => {
    const a = instance(13);
    const b = instance(14);
    const inboxA = randomUUID();
    const inboxB = randomUUID();
    const gotA: WhatsappCommand[] = [];
    const gotB: WhatsappCommand[] = [];
    const known = new Set<string>([inboxA, inboxB]);
    closers.push(
      await subscribeWhatsappCommands(
        a.valkey,
        (c) => void (known.has(c.inboxId) && gotA.push(c)),
        whatsappCommandsChannel(a.prefix),
      ),
      await subscribeWhatsappCommands(
        b.valkey,
        (c) => void (known.has(c.inboxId) && gotB.push(c)),
        whatsappCommandsChannel(b.prefix),
      ),
    );

    await publishWhatsappCommand(
      a.valkey,
      { type: "disconnect", workspaceId: randomUUID(), inboxId: inboxA },
      whatsappCommandsChannel(a.prefix),
    );
    await publishWhatsappCommand(
      b.valkey,
      { type: "disconnect", workspaceId: randomUUID(), inboxId: inboxB },
      whatsappCommandsChannel(b.prefix),
    );
    await waitFor(() => gotA.length >= 1 && gotB.length >= 1);
    await new Promise((r) => setTimeout(r, 200));

    expect(gotA.map((c) => c.inboxId)).toEqual([inboxA]);
    expect(gotB.map((c) => c.inboxId)).toEqual([inboxB]);
  });
});
