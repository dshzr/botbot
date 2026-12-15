import { createHash } from "node:crypto";
import type { ToolResultCache } from "@botbot/agent";
import type { Redis } from "ioredis";

/** Vida do cache de resultados: cobre novas tentativas do job sem guardar dados por muito tempo. */
export const TOOL_CACHE_TTL_SECONDS = 15 * 60;

/**
 * Chave do cache de um turno. O turno responde ao bloco pendente de mensagens do contato, e a
 * primeira mensagem do bloco não muda entre novas tentativas do job (nem se chegar mais uma
 * mensagem no meio); depois que o bot responde, o próximo bloco começa em outra mensagem.
 */
export function toolCacheKey(prefix: string, conversationId: string, firstMessageId: string) {
  return `${prefix}:toolcache:${conversationId}:${firstMessageId}`;
}

/**
 * Cache de resultados de ferramentas no Valkey (um hash por turno, com TTL curto), para a nova
 * tentativa do job não repetir um POST ou uma chamada MCP que já deu certo ou que pode ter dado
 * certo (marcador `in_flight` via `HSETNX`, mesmo TTL). Guarda só a saída que a ferramenta
 * devolveu ao modelo (já sem segredos); o campo é o hash da chave do `runTurn`.
 */
export function valkeyToolCache(
  valkey: Redis,
  key: string,
  ttlSeconds = TOOL_CACHE_TTL_SECONDS,
): ToolResultCache {
  const field = (k: string) => createHash("sha256").update(k).digest("hex");
  return {
    async get(k) {
      const raw = await valkey.hget(key, field(k));
      return raw === null ? undefined : JSON.parse(raw);
    },
    async set(k, value) {
      const json = JSON.stringify(value);
      if (json === undefined) return;
      await valkey.multi().hset(key, field(k), json).expire(key, ttlSeconds).exec();
    },
    async setIfAbsent(k, value) {
      const json = JSON.stringify(value);
      if (json === undefined) return false;
      const res = await valkey.multi().hsetnx(key, field(k), json).expire(key, ttlSeconds).exec();
      const [err, created] = res?.[0] ?? [new Error("transação descartada"), 0];
      if (err) throw err;
      return created === 1;
    },
    async delete(k) {
      await valkey.hdel(key, field(k));
    },
  };
}
