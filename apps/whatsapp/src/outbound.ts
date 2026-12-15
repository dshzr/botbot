import { type Db, scoped } from "@botbot/db";
import { baseMediaType, type FileStore, kindOfMedia } from "@botbot/files";
import {
  E164,
  publishWhatsappSendReply,
  type WhatsappSendReply,
  type WhatsappSendRequest,
  whatsappSentChannel,
} from "@botbot/queue";
import type { AnyMessageContent } from "baileys";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { SessionManager } from "./session-manager.ts";

/** Parte enviada fica marcada por um dia: o mesmo pedido de novo não manda em dobro. */
export const SENT_TTL_MS = 86_400_000;

export type OutboundSenderDeps = {
  db: Db;
  valkey: Pick<Redis, "publish" | "set" | "exists">;
  files: FileStore;
  log: Logger;
  sessions: Pick<SessionManager, "connectedSocket">;
  /** Prefixo dos canais e chaves no Valkey (só muda em testes). */
  prefix?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type OutboundSender = {
  handle(request: WhatsappSendRequest): Promise<void>;
  /** Espera os envios em andamento (testes e desligamento). */
  idle(): Promise<void>;
};

/** `externalId` do contato → JID: número E.164 vira `<dígitos>@s.whatsapp.net`, LID fica igual. */
export function jidFor(externalId: string): string | null {
  if (E164.test(externalId)) return `${externalId.slice(1)}@s.whatsapp.net`;
  if (/^\d+@lid$/.test(externalId)) return externalId;
  return null;
}

const sentKey = (prefix: string | undefined, inboxId: string, id: string) =>
  `${prefix ? `${prefix}:` : ""}whatsapp:sent:${inboxId}:${id}`;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Envio humanizado no serviço `whatsapp`: para cada pedido do worker, marca as mensagens do
 * contato como lidas e, parte por parte, mostra "digitando" pelo tempo planejado, envia com o id
 * que o worker já gravou, para o "digitando" e espera a pausa. Confirma cada parte (`progress`) e
 * no fim `done`, ou `failed` com o motivo. Pedidos da mesma caixa saem um de cada vez, na ordem.
 * O log leva só ids e contagens, nunca o texto.
 */
export function createOutboundSender(deps: OutboundSenderDeps): OutboundSender {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const channel = whatsappSentChannel(deps.prefix);
  const chains = new Map<string, Promise<void>>();

  const reply = async (r: WhatsappSendReply) => {
    try {
      await publishWhatsappSendReply(deps.valkey, r, channel);
    } catch (err) {
      deps.log.warn(
        { errorType: err instanceof Error ? err.name : typeof err, type: r.type },
        "resposta do envio não publicada",
      );
    }
  };

  async function content(
    request: WhatsappSendRequest,
    text: string,
  ): Promise<AnyMessageContent | null> {
    if (!request.mediaId) return { text };
    const media = await scoped(deps.db, request.workspaceId).media.get(request.mediaId);
    if (!media) return null;
    const bytes = Buffer.from(await deps.files.get(media.fileKey));
    const mimetype = baseMediaType(media.mediaType);
    const caption = text || undefined;
    const kind = kindOfMedia(media.mediaType);
    if (kind === "image") return { image: bytes, mimetype, ...(caption ? { caption } : {}) };
    // Áudio não tem legenda no WhatsApp: com texto, vai como documento.
    if (kind === "audio" && !caption) return { audio: bytes, mimetype };
    return {
      document: bytes,
      mimetype,
      fileName: media.filename ?? "arquivo",
      ...(caption ? { caption } : {}),
    };
  }

  async function run(request: WhatsappSendRequest): Promise<void> {
    const { requestId, inboxId } = request;
    const fail = (reason: "desconectado" | "expirado" | "falha", extra: object = {}) => {
      deps.log.warn({ inboxId, requestId, reason, ...extra }, "envio do whatsapp não concluído");
      return reply({ type: "failed", requestId, reason });
    };
    const connection = () => {
      const c = deps.sessions.connectedSocket(inboxId);
      return c && c.workspaceId === request.workspaceId ? c.socket : null;
    };
    if (now() > request.expiresAt) return fail("expirado");
    let socket = connection();
    if (!socket) return fail("desconectado");
    const jid = jidFor(request.to);
    if (!jid) return fail("falha", { cause: "destino" });

    if (request.readIds.length > 0) {
      try {
        await socket.readMessages(
          request.readIds.map((id) => ({ remoteJid: jid, id, fromMe: false })),
        );
      } catch (err) {
        deps.log.warn(
          { inboxId, errorType: err instanceof Error ? err.name : typeof err },
          "falha ao marcar como lida",
        );
      }
    }

    let sent = 0;
    for (const [i, part] of request.parts.entries()) {
      const key = sentKey(deps.prefix, inboxId, part.id);
      if ((await deps.valkey.exists(key)) > 0) {
        await reply({ type: "progress", requestId, partId: part.id });
        continue;
      }
      socket = connection();
      if (!socket) return fail("desconectado", { sent });
      let body: AnyMessageContent | null;
      try {
        body = await content(request, part.text);
      } catch (err) {
        return fail("falha", { cause: "midia", errorType: err instanceof Error ? err.name : "" });
      }
      if (!body) return fail("falha", { cause: "midia" });

      await presence(socket, "composing", jid);
      await sleep(part.typingMs);
      const current = connection();
      if (!current) return fail("desconectado", { sent });
      try {
        await current.sendMessage(jid, body, { messageId: part.id });
      } catch (err) {
        await presence(current, "paused", jid);
        return fail("falha", { sent, errorType: err instanceof Error ? err.name : typeof err });
      }
      await deps.valkey.set(key, "1", "PX", SENT_TTL_MS);
      sent += 1;
      await reply({ type: "progress", requestId, partId: part.id });
      await presence(current, "paused", jid);
      if (i < request.parts.length - 1) await sleep(part.pauseMs);
    }
    deps.log.info({ inboxId, requestId, parts: request.parts.length, sent }, "resposta enviada");
    await reply({ type: "done", requestId });
  }

  /** "Digitando"/"parou": só aparência; falha aqui não impede o envio. */
  async function presence(
    socket: NonNullable<ReturnType<OutboundSenderDeps["sessions"]["connectedSocket"]>>["socket"],
    type: "composing" | "paused",
    jid: string,
  ): Promise<void> {
    try {
      await socket.sendPresenceUpdate(type, jid);
    } catch (err) {
      deps.log.debug(
        { errorType: err instanceof Error ? err.name : typeof err, type },
        "presença não enviada",
      );
    }
  }

  return {
    handle(request) {
      const previous = chains.get(request.inboxId) ?? Promise.resolve();
      const next = previous.then(() =>
        run(request).catch((err) => {
          deps.log.error(
            { inboxId: request.inboxId, errorType: err instanceof Error ? err.name : typeof err },
            "erro no envio do whatsapp",
          );
          return reply({ type: "failed", requestId: request.requestId, reason: "falha" });
        }),
      );
      chains.set(request.inboxId, next);
      void next.then(() => {
        if (chains.get(request.inboxId) === next) chains.delete(request.inboxId);
      });
      return next;
    },
    async idle() {
      await Promise.allSettled([...chains.values()]);
    },
  };
}
