import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadMasterKeys } from "@botbot/core";
import { type Db, scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";

export const testKeys = () =>
  loadMasterKeys({ BOTBOT_MASTER_KEY: randomBytes(32).toString("base64") });

/** URL do Valkey de teste: o mesmo servidor do `.env`, mas no banco 13 (ruling P5-2). */
export function valkeyTestUrl(): string {
  if (!process.env.VALKEY_URL) {
    try {
      process.loadEnvFile(fileURLToPath(new URL("../../../.env", import.meta.url)));
    } catch {
      // sem .env: segue com o ambiente
    }
  }
  const url = process.env.VALKEY_URL;
  if (!url) throw new Error("VALKEY_URL não definida (rode `pnpm db:up` e confira o .env)");
  const u = new URL(url);
  u.pathname = "/13";
  return u.toString();
}

export async function makeWhatsappInbox(db: Db, workspaceId?: string) {
  const ws = workspaceId ?? (await makeWorkspace(db)).id;
  const inbox = await scoped(db, ws).inboxes.insert({
    name: "WhatsApp",
    channel: "whatsapp_qr",
    mode: "humano",
  });
  return { workspaceId: ws, inbox };
}
