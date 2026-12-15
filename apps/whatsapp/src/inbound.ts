import { type IngestDeps, ingestInbound, ingestOwnerReply } from "@botbot/channels";
import { audienceAllows, type MasterKeys } from "@botbot/core";
import {
  getWhatsappInbox,
  type InboxConfig,
  type MessageKind,
  newId,
  scoped,
  WHATSAPP_DEFAULTS,
} from "@botbot/db";
import {
  baseMediaType,
  type FileStore,
  isAllowedMediaType,
  kindOfMedia,
  MAX_MEDIA_BYTES,
  magicMatches,
} from "@botbot/files";
import { cancelPendingInbound, type InboundQueue } from "@botbot/queue";
import {
  type BaileysEventMap,
  getContentType,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  normalizeMessageContent,
  type proto,
  type WAMessage,
} from "baileys";
import type { Logger } from "pino";
import { isSavedContact } from "./address-book.ts";
import {
  type ContactRef,
  lidExternalId,
  parseJid,
  rekeyLidContact,
  resolveContactId,
} from "./lid.ts";

/** Texto gravado no lugar de anexo fora da lista, grande demais ou que não bate com o tipo. */
export const UNSUPPORTED_ATTACHMENT = "[anexo não suportado]";

export const STALE_REASON = "mensagem_atrasada";
export const AUDIENCE_REASON = "fora_do_publico";

export type InboundDeps = Omit<IngestDeps, "queues" | "log"> & {
  keys: MasterKeys;
  log: Logger;
  queues: {
    inbound: Pick<InboundQueue, "add" | "getDeduplicationJobId" | "getJob">;
    outbound: IngestDeps["queues"]["outbound"];
  };
  files: FileStore;
  /** Baixa e decifra a mídia da mensagem (no serviço, `downloadMediaMessage` do Baileys). */
  downloadMedia: (msg: WAMessage) => Promise<Uint8Array>;
};

type Normalized = { kind: MessageKind; text: string; mediaId: string | null };

/** Tipos de conteúdo que viram mensagem. O resto (reação, enquete, protocolo, edição…) é ignorado. */
const TEXT_TYPES = new Set(["conversation", "extendedTextMessage"]);
const MEDIA_TYPES = new Set(["imageMessage", "audioMessage", "documentMessage"]);
const PLACEHOLDER_TYPES = new Set([
  "videoMessage",
  "ptvMessage",
  "stickerMessage",
  "locationMessage",
  "liveLocationMessage",
  "contactMessage",
  "contactsArrayMessage",
]);

/**
 * `messages.upsert` do Baileys. Processa `notify` (tempo real) e `append`: o Baileys entrega como
 * `append` o que chegou com o serviço desligado (nó `offline`) e os ecos do que este aparelho
 * mandou; o histórico vem em outro evento (`messaging-history.set`), que não é assinado.
 * Cada mensagem é tratada isolada: a falha de uma não derruba as outras. Nos logs só vão ids e tipo.
 */
export async function handleUpsert(
  deps: InboundDeps,
  inboxId: string,
  event: BaileysEventMap["messages.upsert"],
): Promise<void> {
  if (event.type !== "notify" && event.type !== "append") return;
  const ref = await getWhatsappInbox(deps.db, inboxId);
  if (!ref) {
    deps.log.debug({ inboxId }, "mensagens ignoradas: caixa não está ativa");
    return;
  }
  for (const m of event.messages) {
    const messageId = m.key?.id ?? null;
    try {
      const outcome = await handleOne(deps, ref.workspaceId, inboxId, m);
      deps.log.debug({ inboxId, messageId, upsert: event.type, outcome }, "mensagem do WhatsApp");
    } catch (err) {
      deps.log.error(
        { inboxId, messageId, errorType: err instanceof Error ? err.name : typeof err },
        "falha ao gravar mensagem do WhatsApp",
      );
    }
  }
}

async function handleOne(
  deps: InboundDeps,
  workspaceId: string,
  inboxId: string,
  m: WAMessage,
): Promise<string> {
  const jid = m.key?.remoteJid;
  const externalId = m.key?.id;
  if (!jid || !externalId) return "sem_id";
  if (isJidGroup(jid) || isJidStatusBroadcast(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)) {
    return "nao_e_contato";
  }
  if (m.key.participant) return "nao_e_contato";
  const parsed = parseJid(jid);
  if (!parsed) return "nao_e_contato";
  if (m.messageStubType) return "sistema";
  // Edição chega embrulhada em `editedMessage` (o normalize do Baileys desembrulha): fora.
  if (!m.message || m.message.editedMessage) return "sistema";
  const content = normalizeMessageContent(m.message);
  const type = content ? getContentType(content) : undefined;
  if (!content || !type) return "sistema";
  if (!TEXT_TYPES.has(type) && !MEDIA_TYPES.has(type) && !PLACEHOLDER_TYPES.has(type)) {
    return "tipo_ignorado";
  }

  const s = scoped(deps.db, workspaceId);
  const fromMe = Boolean(m.key.fromMe);
  // Eco do que o Botbot mandou: o envio grava o id antes de mandar (sem corrida com o eco).
  if (fromMe && (await s.messages.findByExternalId(inboxId, externalId))) return "eco_do_envio";

  const contact = await contactOf(deps, inboxId, m);
  const body = await normalize(deps, workspaceId, m, content, type);
  const at = timestampOf(m) ?? deps.now();

  if (fromMe) {
    const result = await ingestOwnerReply(deps, {
      workspaceId,
      inboxId,
      externalId,
      contact: { externalId: contact.externalId, name: null, phone: contact.phone },
      ...body,
      sentAt: at,
    });
    if (result.handedOff) await cancelPendingInbound(deps.queues.inbound, result.conversationId);
    return result.duplicate ? "duplicada" : "resposta_pelo_celular";
  }

  const inbox = await s.inboxes.get(inboxId);
  const config = (inbox?.config ?? {}) as InboxConfig;
  const staleMinutes = config.staleReplyMinutes ?? WHATSAPP_DEFAULTS.staleReplyMinutes;
  const stale = deps.now().getTime() - at.getTime() > staleMinutes * 60_000;
  const handoff = stale
    ? STALE_REASON
    : (await allowed(deps, inboxId, config, contact, m))
      ? null
      : AUDIENCE_REASON;

  const result = await ingestInbound(deps, {
    workspaceId,
    inboxId,
    externalId,
    contact: {
      externalId: contact.externalId,
      name: m.pushName?.trim() || null,
      phone: contact.phone,
    },
    ...body,
    receivedAt: at,
    handoff,
  });
  if (result.handedOff) await cancelPendingInbound(deps.queues.inbound, result.conversationId);
  if (result.duplicate) return "duplicada";
  return handoff ?? "recebida";
}

/** O contato passa no público do bot? A lista de bloqueados vale antes de tudo. */
async function allowed(
  deps: InboundDeps,
  inboxId: string,
  config: InboxConfig,
  contact: ContactRef,
  m: WAMessage,
): Promise<boolean> {
  const audience = config.audience ?? WHATSAPP_DEFAULTS.audience;
  const saved =
    audience === "fora_dos_contatos"
      ? await isSavedContact(deps, inboxId, [contact.phone, ...lidIdsOf(m)])
      : false;
  return audienceAllows({
    audience,
    allowList: config.allowList,
    blockList: config.blockList,
    phone: contact.phone,
    isSavedContact: saved,
  });
}

function lidIdsOf(m: WAMessage): string[] {
  const ids: string[] = [];
  for (const jid of [m.key.remoteJid, m.key.remoteJidAlt]) {
    const parsed = jid ? parseJid(jid) : null;
    if (parsed?.kind === "lid") ids.push(lidExternalId(parsed.user));
  }
  return ids;
}

/**
 * Contato da conversa. Quando a mensagem traz os dois endereços (LID e número, em `remoteJidAlt`),
 * o contato gravado com o LID passa a ser o do número.
 */
async function contactOf(deps: InboundDeps, inboxId: string, m: WAMessage): Promise<ContactRef> {
  const jid = m.key.remoteJid as string;
  const alt = m.key.remoteJidAlt ? parseJid(m.key.remoteJidAlt) : null;
  const main = parseJid(jid);
  if (main && alt && main.kind !== alt.kind) {
    const pn = main.kind === "pn" ? jid : (m.key.remoteJidAlt as string);
    const lidUser = main.kind === "lid" ? main.user : alt.user;
    const ref = await resolveContactId(deps, inboxId, pn);
    if (ref.phone) await rekeyLidContact(deps, inboxId, lidUser, ref.phone);
    return ref;
  }
  return resolveContactId(deps, inboxId, jid);
}

function timestampOf(m: WAMessage): Date | null {
  const raw = m.messageTimestamp;
  if (raw === null || raw === undefined) return null;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
}

const unsupported: Normalized = { kind: "text", text: UNSUPPORTED_ATTACHMENT, mediaId: null };

/**
 * Texto, legenda e mídia. Imagem, áudio e documento são baixados para o FileStore com a mesma
 * lista de tipos e o mesmo limite de 10 MB do painel; fora disso, `[anexo não suportado]` sem
 * baixar (a mensagem nunca é descartada). Falha ao baixar: fica a legenda, ou o aviso.
 */
async function normalize(
  deps: InboundDeps,
  workspaceId: string,
  m: WAMessage,
  content: proto.IMessage,
  type: string,
): Promise<Normalized> {
  if (type === "conversation")
    return { kind: "text", text: content.conversation ?? "", mediaId: null };
  if (type === "extendedTextMessage") {
    return { kind: "text", text: content.extendedTextMessage?.text ?? "", mediaId: null };
  }
  if (!MEDIA_TYPES.has(type)) return unsupported;

  const media = (content.imageMessage ?? content.audioMessage ?? content.documentMessage) as {
    mimetype?: string | null;
    fileLength?: unknown;
    caption?: string | null;
    fileName?: string | null;
  };
  const caption = media.caption?.trim() ?? "";
  const declared = Number(media.fileLength ?? 0);
  if (!isAllowedMediaType(media.mimetype) || !(declared <= MAX_MEDIA_BYTES)) return unsupported;
  const mediaType = baseMediaType(media.mimetype);

  let bytes: Uint8Array;
  try {
    bytes = await deps.downloadMedia(m);
  } catch (err) {
    deps.log.warn(
      { messageId: m.key.id, mediaType, errorType: err instanceof Error ? err.name : typeof err },
      "falha ao baixar mídia do WhatsApp",
    );
    return caption ? { kind: "text", text: caption, mediaId: null } : unsupported;
  }
  if (bytes.byteLength > MAX_MEDIA_BYTES || !magicMatches(mediaType, bytes)) return unsupported;

  const fileKey = `${workspaceId}/${newId()}`;
  await deps.files.put(fileKey, bytes, mediaType);
  let row: { id: string };
  try {
    row = await scoped(deps.db, workspaceId).media.insert({
      fileKey,
      mediaType,
      sizeBytes: bytes.byteLength,
      filename: media.fileName ?? null,
    });
  } catch (err) {
    await deps.files.delete(fileKey).catch(() => {});
    throw err;
  }
  return { kind: kindOfMedia(mediaType), text: caption, mediaId: row.id };
}
