import type { contacts, conversations, InboxChannel, inboxes } from "@botbot/db";

export type ChannelInbox = typeof inboxes.$inferSelect;
export type ChannelConversation = typeof conversations.$inferSelect;
export type ChannelContact = typeof contacts.$inferSelect;

export type DeliverInput = {
  inbox: ChannelInbox;
  conversation: ChannelConversation;
  contact: ChannelContact;
  /** `id`: a mensagem gravada (o WhatsApp relê a linha e divide a resposta em partes). */
  message: { id: string; text: string; mediaId: string | null };
};

/** Texto do erro de envio que a tela mostra (com "Tentar de novo"). */
export const DELIVERY_FAILED = "Não foi possível entregar a mensagem.";

/**
 * Limite de envios da caixa cheio: a mensagem espera (status `aguardando_limite`) e o job volta
 * em `retryAt`, sem gastar tentativa.
 */
export class ChannelRateLimitedError extends Error {
  override name = "ChannelRateLimitedError";
  readonly retryAt: Date;
  constructor(retryAt: Date) {
    super("limite de envios por hora atingido");
    this.retryAt = retryAt;
  }
}

/**
 * Falha que não deve ser repetida sozinha (o canal pode ter enviado parte dela): a mensagem fica
 * `erro` na hora e quem decide tentar de novo é a pessoa, pela tela.
 */
export class ChannelDeliveryFailedError extends Error {
  override name = "ChannelDeliveryFailedError";
}

/**
 * Um canal entrega a mensagem de saída ao contato. Lançar = falha da entrega (o job `outbound`
 * tenta de novo e marca `erro` na última tentativa; `ChannelDeliveryFailedError` marca na hora e
 * `ChannelRateLimitedError` adia sem gastar tentativa). `externalId` é o id da mensagem no canal,
 * quando existe (WhatsApp, Plano 5).
 */
export interface Channel {
  kind: InboxChannel;
  deliver(input: DeliverInput): Promise<{ externalId: string | null }>;
}
