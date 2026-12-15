import { createHash, randomUUID } from "node:crypto";
import { planSend, type SendPlan, typingMsFor } from "@botbot/core";
import { type Db, scoped, WHATSAPP_DEFAULTS } from "@botbot/db";
import {
  type createValkey,
  publishWhatsappSend,
  subscribeWhatsappSendReplies,
  type WhatsappSendReply,
  whatsappSendChannel,
  whatsappSentChannel,
} from "@botbot/queue";
import type { IngestLog } from "./ingest/deps.ts";
import { emit } from "./ingest/events.ts";
import {
  type Channel,
  ChannelDeliveryFailedError,
  ChannelRateLimitedError,
  DELIVERY_FAILED,
  type DeliverInput,
} from "./types.ts";

type Valkey = Pick<ReturnType<typeof createValkey>, "publish" | "eval" | "duplicate">;

/** Sem notícia do serviço `whatsapp` por este tempo → erro de envio (com "Tentar de novo"). */
export const SEND_RESPONSE_TIMEOUT_MS = 60_000;
/** Janela deslizante do limite de envios por hora. */
export const SEND_WINDOW_MS = 3_600_000;
/** Mensagens do contato marcadas como lidas antes de responder (as mais recentes). */
const READ_LIMIT = 10;

export type WhatsappChannelDeps = {
  db: Db;
  /** Conexão de comandos: publica pedidos e eventos, roda o contador; `duplicate` assina. */
  valkey: Valkey;
  eventsChannel: string;
  log: IngestLog;
  /** Prefixo dos canais e chaves no Valkey (só muda em testes). */
  prefix?: string;
  timeoutMs?: number;
  rand?: () => number;
  now?: () => number;
};

export type WhatsappChannel = Channel & { close(): Promise<void> };

/**
 * Id da parte `index` da mensagem no WhatsApp, derivado do id da mensagem: o mesmo pedido gera os
 * mesmos ids (o serviço não reenvia uma parte que já saiu). Formato do Baileys: `3EB0` + 36 hex.
 */
export function waMessageId(messageId: string, index: number): string {
  const hex = createHash("sha256").update(`botbot:${messageId}:${index}`).digest("hex");
  return `3EB0${hex.slice(0, 36).toUpperCase()}`;
}

/** Chave do contador de envios da caixa (sorted set: id da parte → quando foi reservada). */
export const whatsappSendsKey = (inboxId: string, prefix?: string) =>
  `${prefix ? `${prefix}:` : ""}whatsapp:sends:${inboxId}`;

/**
 * Reserva as partes no contador da caixa, numa operação só. Parte já reservada (o mesmo envio de
 * novo) não conta outra vez. Devolve 0 quando reservou ou o instante (ms) em que abre vaga.
 * Contador vazio sempre libera (uma resposta maior que o limite inteiro não trava para sempre).
 */
const RESERVE_SCRIPT = `
local now = tonumber(ARGV[1])
local win = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - win)
local fresh = {}
for i = 4, #ARGV do
  if not redis.call('ZSCORE', KEYS[1], ARGV[i]) then table.insert(fresh, ARGV[i]) end
end
local count = redis.call('ZCARD', KEYS[1])
local n = #fresh
if n > 0 and count > 0 and count + n > max then
  local idx = math.min(count + n - max, count) - 1
  local el = redis.call('ZRANGE', KEYS[1], idx, idx, 'WITHSCORES')
  return tonumber(el[2]) + win
end
for _, m in ipairs(fresh) do redis.call('ZADD', KEYS[1], now, m) end
if n > 0 then redis.call('PEXPIRE', KEYS[1], win) end
return 0
`;

export async function reserveSends(
  valkey: Pick<Valkey, "eval">,
  key: string,
  ids: string[],
  maxPerHour: number,
  now: number,
): Promise<number> {
  const result = await valkey.eval(
    RESERVE_SCRIPT,
    1,
    key,
    String(now),
    String(SEND_WINDOW_MS),
    String(maxPerHour),
    ...ids,
  );
  return Number(result);
}

type Waiter = (reply: WhatsappSendReply) => void;

/**
 * Canal WhatsApp do pipeline (roda no worker). A resposta é planejada aqui (partes, "digitando",
 * pausas), os ids das partes são gravados em `external_id` **antes** do envio (o eco `fromMe` não
 * vira resposta humana) e o pedido vai pelo Valkey para o serviço `whatsapp`, que envia e confirma
 * parte por parte.
 * - Limite por hora da caixa cheio → `ChannelRateLimitedError` (nada gravado; o job volta depois).
 * - Resposta longa: a mensagem fica com a 1ª parte e cada parte seguinte vira uma mensagem `out`.
 * - Serviço fora do ar, sem conexão ou mudo por `timeoutMs` → partes não enviadas ficam `erro`;
 *   se nem a 1ª saiu, `ChannelDeliveryFailedError` (sem nova tentativa automática: o envio pode
 *   ter saído pela metade).
 */
export function whatsappChannel(deps: WhatsappChannelDeps): WhatsappChannel {
  const rand = deps.rand ?? Math.random;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? SEND_RESPONSE_TIMEOUT_MS;
  const waiters = new Map<string, Waiter>();
  let subscription: Promise<{ close(): Promise<void> }> | null = null;

  const subscribe = () => {
    subscription ??= subscribeWhatsappSendReplies(
      deps.valkey,
      (reply) => waiters.get(reply.requestId)?.(reply),
      whatsappSentChannel(deps.prefix),
      (err) =>
        deps.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "resposta do whatsapp inválida",
        ),
    ).catch((err) => {
      subscription = null;
      throw err;
    });
    return subscription;
  };

  async function deliver(input: DeliverInput): Promise<{ externalId: string | null }> {
    const { inbox, conversation, contact } = input;
    const s = scoped(deps.db, inbox.workspaceId);
    const message = await s.messages.get(input.message.id);
    if (!message) throw new ChannelDeliveryFailedError("mensagem não encontrada");

    // Anexo sai numa parte só (o texto é a legenda). Reenvio de uma parte (a mensagem já tem id)
    // tem no máximo o limite de caracteres: também sai numa só, com o mesmo id.
    const plan: SendPlan =
      message.mediaId !== null ? single(message.text, rand) : planSend(message.text, rand);
    if (plan.parts.length === 0) Object.assign(plan, single("", rand));
    const ids = plan.parts.map((_, i) =>
      i === 0 && message.externalId ? message.externalId : waMessageId(message.id, i),
    );

    const max = inbox.config.maxSendsPerHour ?? WHATSAPP_DEFAULTS.maxSendsPerHour;
    const retryAt = await reserveSends(
      deps.valkey,
      whatsappSendsKey(inbox.id, deps.prefix),
      ids,
      max,
      now(),
    );
    if (retryAt > 0) throw new ChannelRateLimitedError(new Date(Math.max(retryAt, now() + 1)));
    await subscribe();

    // Ids gravados antes de enviar.
    const first = ids[0] as string;
    if (message.externalId === null) {
      const updated = await s.messages.setExternalId(
        message.id,
        first,
        plan.parts.length > 1 ? { text: plan.parts[0] as string } : {},
      );
      if (!updated) throw new ChannelDeliveryFailedError("id do WhatsApp em uso");
      if (plan.parts.length > 1) {
        await emit(deps, inbox.workspaceId, "message.updated", {
          conversationId: conversation.id,
          message: updated,
        });
      }
    }
    const extra = new Map<string, string>();
    for (let i = 1; i < plan.parts.length; i++) {
      const row = await s.messages.insertOutbound({
        conversationId: conversation.id,
        inboxId: inbox.id,
        author: message.author as "bot" | "human" | "system",
        kind: "text",
        text: plan.parts[i] as string,
        externalId: ids[i] as string,
        agentRunId: message.agentRunId,
      });
      extra.set(ids[i] as string, row.id);
      await emit(deps, inbox.workspaceId, "message.created", {
        conversationId: conversation.id,
        message: row,
      });
    }

    const markExtra = async (partId: string, status: "enviada" | "erro") => {
      const rowId = extra.get(partId);
      if (!rowId) return;
      extra.delete(partId);
      const row = await s.messages.setSendStatus(
        rowId,
        status,
        status === "erro" ? { error: DELIVERY_FAILED } : {},
      );
      await emit(deps, inbox.workspaceId, "message.updated", {
        conversationId: conversation.id,
        message: row,
      });
    };

    const sent = new Set<string>();
    let outcome: "done" | "failed" | "timeout";
    try {
      outcome = await send(
        {
          requestId: randomUUID(),
          workspaceId: inbox.workspaceId,
          inboxId: inbox.id,
          to: contact.externalId,
          readIds: await recentInboundIds(s, conversation.id),
          mediaId: message.mediaId,
          parts: plan.parts.map((text, i) => ({
            id: ids[i] as string,
            text,
            typingMs: plan.typingMs[i] as number,
            pauseMs: plan.pausesMs[i] ?? 0,
          })),
          expiresAt: now() + timeoutMs,
        },
        async (partId) => {
          sent.add(partId);
          await markExtra(partId, "enviada");
        },
      );
    } catch (err) {
      deps.log.warn(
        { errorType: err instanceof Error ? err.name : typeof err },
        "pedido de envio não publicado",
      );
      outcome = "failed";
    }
    if (outcome !== "done") {
      for (const partId of [...extra.keys()]) await markExtra(partId, "erro");
      deps.log.warn(
        { inboxId: inbox.id, outcome, sent: sent.size },
        "envio do whatsapp incompleto",
      );
      if (!sent.has(first)) throw new ChannelDeliveryFailedError(`whatsapp: ${outcome}`);
    }
    return { externalId: first };
  }

  /**
   * Publica o pedido e espera a resposta. A espera renova a cada parte confirmada (uma resposta
   * longa passa de 60 s de "digitando"); ninguém ouvindo = falha na hora.
   */
  function send(
    request: Parameters<typeof publishWhatsappSend>[1],
    onPart: (partId: string) => Promise<void>,
  ): Promise<"done" | "failed" | "timeout"> {
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      let chain = Promise.resolve();
      const finish = (outcome: "done" | "failed" | "timeout") => {
        clearTimeout(timer);
        waiters.delete(request.requestId);
        // As confirmações das partes terminam de gravar antes do resultado.
        chain.then(() => resolve(outcome), reject);
      };
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish("timeout"), timeoutMs);
      };
      waiters.set(request.requestId, (reply) => {
        if (reply.type === "progress") {
          arm();
          chain = chain.then(() => onPart(reply.partId));
        } else finish(reply.type === "done" ? "done" : "failed");
      });
      arm();
      publishWhatsappSend(deps.valkey, request, whatsappSendChannel(deps.prefix)).then(
        (receivers) => {
          if (receivers === 0) finish("failed");
        },
        (err) => {
          clearTimeout(timer);
          waiters.delete(request.requestId);
          reject(err);
        },
      );
    });
  }

  return {
    kind: "whatsapp_qr",
    deliver,
    async close() {
      const sub = subscription;
      subscription = null;
      if (sub) await (await sub.catch(() => null))?.close();
    },
  };
}

function single(text: string, rand: () => number): SendPlan {
  const trimmed = text.trim();
  return { parts: [trimmed], typingMs: [typingMsFor(trimmed.length, rand)], pausesMs: [] };
}

/** Ids no WhatsApp das últimas mensagens do contato (para marcar como lidas). */
async function recentInboundIds(
  s: ReturnType<typeof scoped>,
  conversationId: string,
): Promise<string[]> {
  const recent = await s.messages.listFor(conversationId, { limit: 20 });
  return recent
    .filter((m) => m.direction === "in" && m.externalId)
    .map((m) => m.externalId as string)
    .slice(-READ_LIMIT);
}
