import { scoped, whatsappAuth } from "@botbot/db";
import { useTestDb } from "@botbot/db/testing";
import { BufferJSON, proto } from "baileys";
import { describe, expect, it } from "vitest";
import { usePostgresAuthState } from "../src/auth-state.ts";
import { makeWhatsappInbox, testKeys } from "./helpers.ts";

const t = useTestDb();
const keys = testKeys();

describe("usePostgresAuthState", () => {
  it("saveCreds grava cifrado e um restart lê as mesmas credenciais", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    const deps = { db: t.db(), keys, workspaceId };
    const first = await usePostgresAuthState(deps, inbox.id);
    first.state.creds.me = { id: "5511999990000:3@s.whatsapp.net", name: "Loja" };
    await first.saveCreds();

    const rows = await t.db().select().from(whatsappAuth);
    const row = rows.find((r) => r.inboxId === inbox.id && r.key === "creds");
    expect(row).toBeDefined();
    // Nada legível no banco: nem nomes de campo, nem o número.
    expect(row?.valueEncrypted).not.toMatch(/noiseKey|5511999990000|Loja/);
    expect(row?.valueEncrypted.startsWith("v1.")).toBe(true);

    const again = await usePostgresAuthState(deps, inbox.id);
    expect(again.state.creds.me?.id).toBe("5511999990000:3@s.whatsapp.net");
    expect(again.state.creds.registrationId).toBe(first.state.creds.registrationId);
    expect(Buffer.from(again.state.creds.noiseKey.public)).toEqual(
      Buffer.from(first.state.creds.noiseKey.public),
    );
    expect(JSON.stringify(again.state.creds, BufferJSON.replacer)).toBe(
      JSON.stringify(first.state.creds, BufferJSON.replacer),
    );
  });

  it("sem sessão gravada começa com credenciais novas e não grava nada até saveCreds", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    const auth = await usePostgresAuthState({ db: t.db(), keys, workspaceId }, inbox.id);
    expect(auth.state.creds.me).toBeUndefined();
    expect(await scoped(t.db(), workspaceId).whatsappAuth.count(inbox.id)).toBe(0);
  });

  it("chaves do Signal: grava, lê, apaga com null e separa tipos com prefixo parecido", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    const auth = await usePostgresAuthState({ db: t.db(), keys, workspaceId }, inbox.id);
    const k = auth.state.keys;
    await k.set({
      session: { "5511999990000.0": new Uint8Array([1, 2, 3]) },
      "sender-key": { "g1::a.0": new Uint8Array([9]) },
      "sender-key-memory": { g1: { "a@s.whatsapp.net": true } },
      "lid-mapping": { "5511999990000": "123456789", "123456789_reverse": "5511999990000" },
      "app-state-sync-key": { AAAA: { keyData: new Uint8Array([7, 7]) } },
    });

    const sessions = await k.get("session", ["5511999990000.0", "inexistente"]);
    expect(Buffer.from(sessions["5511999990000.0"] as Uint8Array)).toEqual(Buffer.from([1, 2, 3]));
    expect(sessions.inexistente).toBeUndefined();
    expect(await k.get("lid-mapping", ["5511999990000"])).toEqual({ "5511999990000": "123456789" });
    const sync = await k.get("app-state-sync-key", ["AAAA"]);
    expect(sync.AAAA).toBeInstanceOf(proto.Message.AppStateSyncKeyData);

    const ids: string[] = [];
    for await (const id of k.listIds?.("sender-key") ?? []) ids.push(id);
    expect(ids).toEqual(["g1::a.0"]);

    await k.set({ session: { "5511999990000.0": null } });
    expect(await k.get("session", ["5511999990000.0"])).toEqual({});

    const raw = await t.db().select().from(whatsappAuth);
    for (const r of raw.filter((r) => r.inboxId === inbox.id)) {
      expect(r.valueEncrypted).not.toMatch(/5511999990000|123456789/);
    }
  });

  it("clear apaga todas as chaves da caixa e só dela", async () => {
    const a = await makeWhatsappInbox(t.db());
    const b = await makeWhatsappInbox(t.db(), a.workspaceId);
    const authA = await usePostgresAuthState(
      { db: t.db(), keys, workspaceId: a.workspaceId },
      a.inbox.id,
    );
    const authB = await usePostgresAuthState(
      { db: t.db(), keys, workspaceId: a.workspaceId },
      b.inbox.id,
    );
    for (const auth of [authA, authB]) {
      await auth.saveCreds();
      await auth.state.keys.set({ "pre-key": { "1": auth.state.creds.signedIdentityKey } });
    }
    const repo = scoped(t.db(), a.workspaceId).whatsappAuth;
    expect(await repo.count(a.inbox.id)).toBe(2);

    await authA.clear();
    expect(await repo.count(a.inbox.id)).toBe(0);
    expect(await repo.count(b.inbox.id)).toBe(2);
  });

  it("outro workspace não lê nem grava a sessão da caixa", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    const mine = await usePostgresAuthState({ db: t.db(), keys, workspaceId }, inbox.id);
    mine.state.creds.me = { id: "5511999990001:1@s.whatsapp.net" };
    await mine.saveCreds();

    const other = await makeWhatsappInbox(t.db());
    const theirs = await usePostgresAuthState(
      { db: t.db(), keys, workspaceId: other.workspaceId },
      inbox.id,
    );
    expect(theirs.state.creds.me).toBeUndefined();
    await expect(theirs.saveCreds()).rejects.toThrow(/caixa não encontrada/);
  });

  it("chave mestra errada não abre a sessão", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await (await usePostgresAuthState({ db: t.db(), keys, workspaceId }, inbox.id)).saveCreds();
    await expect(
      usePostgresAuthState({ db: t.db(), keys: testKeys(), workspaceId }, inbox.id),
    ).rejects.toThrow();
  });
});
