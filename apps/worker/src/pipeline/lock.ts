import { randomBytes } from "node:crypto";
import type { Redis } from "ioredis";

export const conversationLockKey = (prefix: string, conversationId: string) =>
  `${prefix}:conversation:${conversationId}`;

/** Trava de envio da caixa: um envio por vez em cada caixa, caixas diferentes em paralelo. */
export const inboxSendLockKey = (prefix: string, inboxId: string) =>
  `${prefix}:inbox-send:${inboxId}`;

/** Renova só se a trava ainda é deste dono. */
const RENEW = `if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
end
return 0`;

/** Solta só se a trava ainda é deste dono (comparar e apagar atômico). */
const RELEASE = `if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0`;

export type ConversationLock = {
  /** Abortado se a trava se perder (renovação falhou ou outro dono). */
  signal: AbortSignal;
  release(): Promise<void>;
};

type LockClient = Pick<Redis, "set" | "eval">;

/**
 * Trava da conversa: `SET NX PX ttl` com token aleatório, renovada a cada `renewMs` enquanto o
 * dono vive. Worker que morre deixa de renovar e a trava expira em até `ttlMs`. `null` = ocupada.
 */
export async function acquireLock(
  valkey: LockClient,
  key: string,
  opts: { ttlMs: number; renewMs: number; onError?: (err: unknown) => void },
): Promise<ConversationLock | null> {
  const token = randomBytes(16).toString("hex");
  const ok = await valkey.set(key, token, "PX", opts.ttlMs, "NX");
  if (ok !== "OK") return null;
  const lost = new AbortController();
  const timer = setInterval(() => {
    valkey
      .eval(RENEW, 1, key, token, String(opts.ttlMs))
      .then((r) => {
        if (Number(r) !== 1) lost.abort(new Error("trava_perdida"));
      })
      .catch((err: unknown) => {
        opts.onError?.(err);
      });
  }, opts.renewMs);
  timer.unref();
  return {
    signal: lost.signal,
    release: async () => {
      clearInterval(timer);
      await valkey.eval(RELEASE, 1, key, token);
    },
  };
}
