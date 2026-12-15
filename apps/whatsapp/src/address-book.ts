import { normalizeE164 } from "@botbot/core";
import type { Contact } from "baileys";
import { parseJid } from "./lid.ts";
import { type StoreDeps, sessionStore } from "./session-store.ts";

/** Prefixo próprio em `whatsapp_auth` (fora dos tipos do key store do Baileys). */
const PREFIX = "botbot-contact:";
const keyOf = (id: string) => `${PREFIX}${id}`;

/** Ids de agenda de um contato do Baileys: o número em E.164 e/ou o LID (`<lid>@lid`). */
function idsOf(contact: Partial<Contact>): string[] {
  const ids = new Set<string>();
  for (const jid of [contact.id, contact.lid, contact.phoneNumber]) {
    if (!jid) continue;
    const parsed = parseJid(jid);
    if (!parsed) continue;
    if (parsed.kind === "pn") {
      const phone = normalizeE164(parsed.user);
      if (phone) ids.add(phone);
    } else {
      ids.add(`${parsed.user}@lid`);
    }
  }
  return [...ids];
}

/**
 * Agenda do celular conectado, do jeito que o Baileys sincroniza (`contacts.upsert` e
 * `contacts.update`): `name` é o nome salvo na agenda; só o `notify` (nome de perfil) não conta.
 * Guardada cifrada em `whatsapp_auth` (some no logout). Base do público `fora_dos_contatos`.
 */
export async function handleContacts(
  deps: StoreDeps,
  inboxId: string,
  contacts: Partial<Contact>[],
): Promise<void> {
  const store = await sessionStore(deps, inboxId);
  if (!store) return;
  const saved: Record<string, true> = {};
  const removed: string[] = [];
  for (const contact of contacts) {
    const ids = idsOf(contact);
    if (contact.name) for (const id of ids) saved[keyOf(id)] = true;
    // `name` vazio numa atualização: o contato saiu da agenda.
    else if (contact.name === null || contact.name === "") removed.push(...ids.map(keyOf));
  }
  await store.set(saved);
  await store.remove(removed);
}

/** O contato (número em E.164 e/ou id `<lid>@lid`) está salvo na agenda? */
export async function isSavedContact(
  deps: StoreDeps,
  inboxId: string,
  ids: (string | null)[],
): Promise<boolean> {
  const keys = ids.filter((id): id is string => Boolean(id)).map(keyOf);
  if (keys.length === 0) return false;
  const store = await sessionStore(deps, inboxId);
  if (!store) return false;
  return Object.keys(await store.get(keys)).length > 0;
}
