import { normalizeE164 } from "@botbot/core";
import { scoped } from "@botbot/db";
import { jidDecode } from "baileys";
import { type StoreDeps, sessionStore } from "./session-store.ts";

export type ContactRef = { externalId: string; phone: string | null };

const PN_SERVERS = new Set(["s.whatsapp.net", "c.us", "hosted"]);
const LID_SERVERS = new Set(["lid", "hosted.lid"]);

/** Chaves do mapeamento que o Baileys grava (tipo `lid-mapping` do key store). */
const pnToLidKey = (pnUser: string) => `lid-mapping:${pnUser}`;
const lidToPnKey = (lidUser: string) => `lid-mapping:${lidUser}_reverse`;

/** `5511988887777:12@s.whatsapp.net` → `{ kind: "pn", user: "5511988887777" }`. */
export function parseJid(jid: string): { kind: "pn" | "lid"; user: string } | null {
  const decoded = jidDecode(jid);
  if (!decoded?.user) return null;
  if (PN_SERVERS.has(decoded.server)) return { kind: "pn", user: decoded.user };
  if (LID_SERVERS.has(decoded.server)) return { kind: "lid", user: decoded.user };
  return null;
}

/** Id externo de um contato que só tem LID: `98765@lid` (sem o aparelho). */
export const lidExternalId = (lidUser: string) => `${lidUser}@lid`;

/**
 * Id do contato no Botbot a partir do JID do WhatsApp. O `externalId` é o número em E.164 sempre
 * que conhecido; sem número, fica o LID (`<lid>@lid`). Usa o mapeamento LID ↔ número que o
 * Baileys guarda em `whatsapp_auth`. Quando um LID ganha número, o contato gravado com o LID é
 * atualizado para o número (o mesmo contato, sem duplicar).
 */
export async function resolveContactId(
  deps: StoreDeps,
  inboxId: string,
  jid: string,
): Promise<ContactRef> {
  const parsed = parseJid(jid);
  if (!parsed) throw new Error("jid não é de um contato");
  const store = await sessionStore(deps, inboxId);

  if (parsed.kind === "pn") {
    const phone = normalizeE164(parsed.user);
    if (!phone) throw new Error("número inválido no jid");
    const lid = store
      ? (await store.get([pnToLidKey(parsed.user)]))[pnToLidKey(parsed.user)]
      : null;
    if (typeof lid === "string" && lid) await rekeyLidContact(deps, inboxId, lid, phone);
    return { externalId: phone, phone };
  }

  const pn = store ? (await store.get([lidToPnKey(parsed.user)]))[lidToPnKey(parsed.user)] : null;
  const phone = typeof pn === "string" ? normalizeE164(pn) : null;
  if (phone) {
    await rekeyLidContact(deps, inboxId, parsed.user, phone);
    return { externalId: phone, phone };
  }
  return { externalId: lidExternalId(parsed.user), phone: null };
}

/**
 * O contato gravado com o LID passa a ser o do número (a mensagem trouxe os dois, ou o Baileys
 * aprendeu o mapeamento). Se já existe contato com o número, o do LID fica como está.
 */
export async function rekeyLidContact(
  deps: StoreDeps,
  inboxId: string,
  lidUser: string,
  phone: string,
): Promise<void> {
  const store = await sessionStore(deps, inboxId);
  if (!store) return;
  await scoped(deps.db, store.workspaceId).contacts.rekey(inboxId, lidExternalId(lidUser), phone, {
    phone,
  });
}
