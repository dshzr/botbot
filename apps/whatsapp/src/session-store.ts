import { decryptSecret, encryptSecret, type MasterKeys } from "@botbot/core";
import { type Db, getWhatsappInbox, scoped } from "@botbot/db";
import { BufferJSON } from "baileys";

export type StoreDeps = { db: Db; keys: MasterKeys };

/**
 * Leitura e escrita avulsas em `whatsapp_auth`, no mesmo formato do `usePostgresAuthState`
 * (JSON do Baileys cifrado). Serve para o mapeamento LID ↔ número e a agenda; tudo some no logout.
 */
export async function sessionStore(deps: StoreDeps, inboxId: string) {
  const ref = await getWhatsappInbox(deps.db, inboxId);
  if (!ref) return null;
  const repo = scoped(deps.db, ref.workspaceId).whatsappAuth;
  return {
    workspaceId: ref.workspaceId,
    async get(keys: string[]): Promise<Record<string, unknown>> {
      if (keys.length === 0) return {};
      const out: Record<string, unknown> = {};
      for (const row of await repo.get(inboxId, keys)) {
        out[row.key] = JSON.parse(decryptSecret(row.valueEncrypted, deps.keys), BufferJSON.reviver);
      }
      return out;
    },
    async set(entries: Record<string, unknown>): Promise<void> {
      const rows = Object.entries(entries).map(([key, value]) => ({
        key,
        valueEncrypted: encryptSecret(JSON.stringify(value, BufferJSON.replacer), deps.keys),
      }));
      if (rows.length > 0) await repo.upsert(inboxId, rows);
    },
    async remove(keys: string[]): Promise<void> {
      if (keys.length > 0) await repo.remove(inboxId, keys);
    },
  };
}
