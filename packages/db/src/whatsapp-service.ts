import { and, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "./client.ts";
import { inboxes } from "./schema/inboxes.ts";
import { WHATSAPP_CREDS_KEY, whatsappAuth } from "./schema/whatsapp.ts";

/**
 * Consultas do serviço `whatsapp` sem workspace (a outra exceção além de `public.ts`): o serviço
 * acha o workspace da caixa pelo id e, no boot, lista as caixas a religar. Só devolvem id e
 * workspace; o resto passa por `scoped(db, workspaceId)`.
 */
export type WhatsappInboxRef = { id: string; workspaceId: string };

/** Caixa `whatsapp_qr` ativa pelo id, ou `null`. */
export async function getWhatsappInbox(
  db: DbExecutor,
  inboxId: string,
): Promise<WhatsappInboxRef | null> {
  const [row] = await db
    .select({ id: inboxes.id, workspaceId: inboxes.workspaceId })
    .from(inboxes)
    .where(
      and(eq(inboxes.id, inboxId), eq(inboxes.channel, "whatsapp_qr"), eq(inboxes.status, "ativa")),
    );
  return row ?? null;
}

/** Caixas `whatsapp_qr` ativas que têm sessão gravada (credenciais): religadas no boot. */
export async function listWhatsappInboxesWithSession(db: DbExecutor): Promise<WhatsappInboxRef[]> {
  return db
    .select({ id: inboxes.id, workspaceId: inboxes.workspaceId })
    .from(inboxes)
    .where(
      and(
        eq(inboxes.channel, "whatsapp_qr"),
        eq(inboxes.status, "ativa"),
        sql`exists (select 1 from ${whatsappAuth} where ${whatsappAuth.inboxId} = ${inboxes.id} and ${whatsappAuth.key} = ${WHATSAPP_CREDS_KEY})`,
      ),
    );
}
