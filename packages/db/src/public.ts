import { and, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "./client.ts";
import { inboxes } from "./schema/inboxes.ts";

/**
 * Consultas das rotas públicas (widget e página `/c/<slug>`). São as ÚNICAS sem workspace: acham a
 * caixa pela chave pública ou pelo slug, só se estiver `ativa`, e devolvem só o que a rota pública
 * precisa para descobrir o workspace. O resto passa por `scoped(db, workspaceId)`.
 */
const publicFields = {
  id: inboxes.id,
  workspaceId: inboxes.workspaceId,
  channel: inboxes.channel,
  config: inboxes.config,
  status: inboxes.status,
  publicKey: inboxes.publicKey,
};

export type PublicInbox = {
  id: string;
  workspaceId: string;
  channel: (typeof inboxes.$inferSelect)["channel"];
  config: (typeof inboxes.$inferSelect)["config"];
  status: "ativa";
  publicKey: string;
};

export async function getByPublicKey(
  db: DbExecutor,
  publicKey: string,
): Promise<PublicInbox | null> {
  const [row] = await db
    .select(publicFields)
    .from(inboxes)
    .where(and(eq(inboxes.publicKey, publicKey), eq(inboxes.status, "ativa")));
  return (row as PublicInbox | undefined) ?? null;
}

/** Página pública pelo `slug` (único entre todos os workspaces). */
export async function getBySlug(db: DbExecutor, slug: string): Promise<PublicInbox | null> {
  const [row] = await db
    .select(publicFields)
    .from(inboxes)
    .where(
      and(
        sql`${inboxes.config}->>'slug' = ${slug}`,
        eq(inboxes.channel, "pagina_publica"),
        eq(inboxes.status, "ativa"),
      ),
    );
  return (row as PublicInbox | undefined) ?? null;
}
