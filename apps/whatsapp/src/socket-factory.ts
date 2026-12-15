import {
  type AnyMessageContent,
  type AuthenticationState,
  type BaileysEventMap,
  Browsers,
  type Contact,
  makeCacheableSignalKeyStore,
  makeWASocket,
  type WAMessageKey,
  type WAPresence,
} from "baileys";
import type { Logger } from "pino";

/**
 * O pedaço do socket do Baileys que o serviço usa. O socket de verdade satisfaz este tipo; os
 * testes injetam um falso (nunca abrem conexão com o WhatsApp).
 */
export type WaSocket = {
  ev: {
    on<K extends keyof BaileysEventMap>(
      event: K,
      listener: (arg: BaileysEventMap[K]) => void,
    ): void;
  };
  /** Conta conectada (`id` é o JID `5511…:device@s.whatsapp.net`), depois de aberta. */
  user?: Contact | undefined;
  requestPairingCode(phoneNumber: string): Promise<string>;
  /** `messageId`: o id gerado pelo Botbot (já gravado em `messages.external_id`). */
  sendMessage(
    jid: string,
    content: AnyMessageContent,
    options: { messageId: string },
  ): Promise<unknown>;
  sendPresenceUpdate(type: WAPresence, toJid?: string): Promise<void>;
  readMessages(keys: WAMessageKey[]): Promise<void>;
  logout(msg?: string): Promise<void>;
  end(error: Error | undefined): void;
};

export type CreateSocket = (input: {
  auth: AuthenticationState;
  log: Logger;
  /** Caixa dona da sessão (o harness do E2E usa para achar o socket falso). */
  inboxId: string;
}) => WaSocket;

/**
 * Socket de verdade: sem histórico completo, sem ficar "online" ao conectar e com o navegador
 * "Botbot". O log do Baileys fica em `warn` (em `debug`/`trace` ele escreve chaves e mensagens).
 */
export const createBaileysSocket: CreateSocket = ({ auth, log }) => {
  const logger = log.child({ lib: "baileys" }, { level: "warn" });
  return makeWASocket({
    auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, logger) },
    logger,
    browser: Browsers.appropriate("Botbot"),
    syncFullHistory: false,
    markOnlineOnConnect: false,
    shouldSyncHistoryMessage: () => false,
  }) as unknown as WaSocket;
};
