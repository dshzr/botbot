import type { contacts, conversations, InboxChannel, inboxes } from "@botbot/db";

export type ChannelInbox = typeof inboxes.$inferSelect;
export type ChannelConversation = typeof conversations.$inferSelect;
export type ChannelContact = typeof contacts.$inferSelect;

export type DeliverInput = {
  inbox: ChannelInbox;
  conversation: ChannelConversation;
  contact: ChannelContact;
  message: { text: string; mediaId: string | null };
};

/**
 * Um canal entrega a mensagem de saída ao contato. Lançar = falha da entrega (o job `outbound`
 * tenta de novo e marca `erro` na última tentativa). `externalId` é o id da mensagem no canal,
 * quando existe (WhatsApp, Plano 5).
 */
export interface Channel {
  kind: InboxChannel;
  deliver(input: DeliverInput): Promise<{ externalId: string | null }>;
}
