import { loadMasterKeys } from "@botbot/core";
import { createDb } from "@botbot/db";
import {
  createValkey,
  eventsChannel,
  subscribeWhatsappCommands,
  whatsappCommandsChannel,
} from "@botbot/queue";
import { handleCommand, resumeSessions } from "./commands.ts";
import { loadEnv } from "./env.ts";
import { createLogger } from "./logger.ts";
import { SessionManager } from "./session-manager.ts";
import { createBaileysSocket } from "./socket-factory.ts";

// Entrada do processo: mantém as sessões do WhatsApp (uma por caixa `whatsapp_qr`), escuta os
// comandos da API pelo Valkey e religa as sessões gravadas no boot.
const env = loadEnv();
const log = createLogger(env);
const db = createDb(env.DATABASE_URL);
const keys = loadMasterKeys(process.env);
const valkey = createValkey(env.VALKEY_URL);
valkey.on("error", (err) => log.error({ errorType: err.name }, "erro na conexão do Valkey"));

const manager = new SessionManager({
  db,
  keys,
  valkey,
  eventsChannel: eventsChannel(),
  createSocket: createBaileysSocket,
  log,
});

const commands = await subscribeWhatsappCommands(
  valkey,
  async (command) => {
    await handleCommand({ db, manager, log }, command);
  },
  whatsappCommandsChannel(),
  (err) =>
    log.error({ errorType: err instanceof Error ? err.name : typeof err }, "erro num comando"),
);
const resumed = await resumeSessions({ db, manager, log });
log.info({ resumed }, "serviço do whatsapp no ar");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    try {
      await commands.close();
      await manager.closeAll();
      await valkey.quit();
      await db.close();
      process.exit(0);
    } catch (err) {
      log.error({ errorType: err instanceof Error ? err.name : typeof err }, "falha ao encerrar");
      process.exit(1);
    }
  });
}
