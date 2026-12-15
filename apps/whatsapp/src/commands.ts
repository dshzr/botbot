import { type Db, getWhatsappInbox, listWhatsappInboxesWithSession } from "@botbot/db";
import type { WhatsappCommand } from "@botbot/queue";
import type { Logger } from "pino";
import type { SessionManager } from "./session-manager.ts";

type Manager = Pick<SessionManager, "start" | "stop" | "logout">;

/**
 * Executa um comando do canal `whatsapp:commands`. A caixa precisa ser `whatsapp_qr` ativa e do
 * workspace que veio no comando; senão o comando é ignorado (com log).
 */
export async function handleCommand(
  deps: { db: Db; manager: Manager; log: Logger },
  command: WhatsappCommand,
): Promise<boolean> {
  const ref = await getWhatsappInbox(deps.db, command.inboxId);
  if (!ref || ref.workspaceId !== command.workspaceId) {
    deps.log.warn({ type: command.type, inboxId: command.inboxId }, "comando para caixa inválida");
    return false;
  }
  deps.log.info({ type: command.type, inboxId: command.inboxId }, "comando do whatsapp");
  switch (command.type) {
    case "connect":
      return deps.manager.start(command.inboxId);
    case "pair":
      return deps.manager.start(command.inboxId, { pairingPhone: command.phone });
    case "disconnect":
      await deps.manager.stop(command.inboxId);
      return true;
    case "logout":
      await deps.manager.logout(command.inboxId);
      return true;
  }
}

/** No boot: religa todas as caixas `whatsapp_qr` ativas que têm sessão gravada. */
export async function resumeSessions(deps: {
  db: Db;
  manager: Pick<SessionManager, "start">;
  log: Logger;
}): Promise<number> {
  const inboxes = await listWhatsappInboxesWithSession(deps.db);
  let started = 0;
  for (const inbox of inboxes) {
    try {
      if (await deps.manager.start(inbox.id)) started += 1;
    } catch (err) {
      deps.log.error(
        { inboxId: inbox.id, errorType: err instanceof Error ? err.name : typeof err },
        "falha ao religar a sessão",
      );
    }
  }
  return started;
}
