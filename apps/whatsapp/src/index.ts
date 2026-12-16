import { loadMasterKeys } from "@botbot/core";
import { createDb } from "@botbot/db";
import { createDiskStore } from "@botbot/files";
import {
  closePipelineQueues,
  createPipelineQueues,
  createValkey,
  eventsChannel,
  subscribeWhatsappCommands,
  subscribeWhatsappSends,
  valkeyEnvPrefix,
  whatsappCommandsChannel,
  whatsappSendChannel,
  whatsappTestChannel,
} from "@botbot/queue";
import { downloadMediaMessage } from "baileys";
import { handleContacts } from "./address-book.ts";
import { handleCommand, resumeSessions } from "./commands.ts";
import { loadEnv } from "./env.ts";
import { createFakeHarness } from "./fake-harness.ts";
import { handleUpsert, type InboundDeps } from "./inbound.ts";
import { createLogger } from "./logger.ts";
import { createOutboundSender } from "./outbound.ts";
import { SessionManager } from "./session-manager.ts";
import { createBaileysSocket } from "./socket-factory.ts";

// Entrada do processo: mantém as sessões do WhatsApp (uma por caixa `whatsapp_qr`), escuta os
// comandos da API e os pedidos de envio do worker pelo Valkey e religa as sessões gravadas no boot.
const env = loadEnv();
const log = createLogger(env);
const db = createDb(env.DATABASE_URL);
const keys = loadMasterKeys(process.env);
const valkey = createValkey(env.VALKEY_URL);
// Prefixo de ambiente dos canais pub/sub: o pub/sub do Valkey ignora o número do banco.
const channelPrefix = valkeyEnvPrefix(env.VALKEY_URL, env.VALKEY_CHANNEL_PREFIX);
valkey.on("error", (err) => log.error({ errorType: err.name }, "erro na conexão do Valkey"));

const queues = createPipelineQueues(env.VALKEY_URL);
const files = createDiskStore(env.FILES_DIR);
// Harness do E2E (só NODE_ENV=test, conferido em env.ts): socket falso, nunca o WhatsApp de verdade.
const harness = env.WHATSAPP_FAKE_SOCKET ? createFakeHarness({ db, log }) : null;
if (harness) log.warn("WHATSAPP_FAKE_SOCKET=1: socket falso e harness de teste ligados");
const inbound: InboundDeps = {
  db,
  keys,
  valkey,
  eventsChannel: eventsChannel(channelPrefix),
  log,
  now: () => new Date(),
  queues,
  files,
  downloadMedia: async (message) =>
    new Uint8Array(await downloadMediaMessage(message, "buffer", {})),
};

const manager = new SessionManager({
  db,
  keys,
  valkey,
  eventsChannel: eventsChannel(channelPrefix),
  createSocket: harness?.createSocket ?? createBaileysSocket,
  log,
  onSocket: {
    upsert: (inboxId, event) => handleUpsert(inbound, inboxId, event),
    contacts: (inboxId, contacts) => handleContacts({ db, keys }, inboxId, contacts),
  },
});

const commands = await subscribeWhatsappCommands(
  valkey,
  async (command) => {
    await handleCommand({ db, manager, log }, command);
  },
  whatsappCommandsChannel(channelPrefix),
  (err) =>
    log.error({ errorType: err instanceof Error ? err.name : typeof err }, "erro num comando"),
);
// Respostas a enviar (o worker planeja; aqui sai com "digitando" e pausas).
const sender = createOutboundSender({
  db,
  valkey,
  files,
  log,
  sessions: manager,
  prefix: channelPrefix,
});
const sends = await subscribeWhatsappSends(
  valkey,
  (request) => sender.handle(request),
  whatsappSendChannel(channelPrefix),
  (err) => log.error({ errorType: err instanceof Error ? err.name : typeof err }, "erro num envio"),
);
const harnessSub = harness
  ? await harness.subscribe(valkey, whatsappTestChannel(channelPrefix))
  : null;
const resumed = await resumeSessions({ db, manager, log });
log.info({ resumed }, "serviço do whatsapp no ar");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    try {
      await commands.close();
      await sends.close();
      await harnessSub?.close();
      await sender.idle();
      await manager.closeAll();
      await closePipelineQueues(queues);
      await valkey.quit();
      await db.close();
      process.exit(0);
    } catch (err) {
      log.error({ errorType: err instanceof Error ? err.name : typeof err }, "falha ao encerrar");
      process.exit(1);
    }
  });
}
