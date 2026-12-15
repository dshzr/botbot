import type { createValkey } from "@botbot/queue";

/** Comandos do Valkey usados aqui (a conexão de comandos da API). */
export type LimitsValkey = Pick<ReturnType<typeof createValkey>, "multi">;

export type VisitorLimitsOptions = {
  valkey: LimitsValkey;
  /** Prefixo das chaves (`<prefixo>:visitor-limits:...`); os testes usam o próprio. */
  prefix: string;
  /** Janela fixa (padrão 10 min). */
  windowMs?: number;
  /** Mensagens por visitante na janela (padrão 20). */
  perVisitor?: number;
  /** Mensagens por IP na janela (padrão 60). */
  perIp?: number;
  /** Sessões novas por IP na janela (padrão 30). */
  sessionsPerIp?: number;
};

export type VisitorLimits = {
  /** Conta a mensagem (visitante e IP) e diz se ainda cabe. Chamar antes de gravar. */
  allowMessage(visitorHash: string, ip: string): Promise<boolean>;
  /** Conta a sessão nova do IP e diz se ainda cabe. */
  allowSession(ip: string): Promise<boolean>;
};

export const DEFAULT_VISITOR_LIMITS = {
  windowMs: 10 * 60_000,
  perVisitor: 20,
  perIp: 60,
  sessionsPerIp: 30,
} as const;

/**
 * Limites das rotas públicas (ruling R-T): janela fixa com contador no Valkey. `INCR` e
 * `PEXPIRE ... NX` na mesma transação: o prazo nasce no primeiro acerto e não se renova (a chave
 * nunca fica sem prazo, mesmo se a conexão cair entre os dois comandos). O visitante entra pelo
 * hash do token, nunca pelo token.
 */
export function createVisitorLimits(opts: VisitorLimitsOptions): VisitorLimits {
  const windowMs = opts.windowMs ?? DEFAULT_VISITOR_LIMITS.windowMs;
  const perVisitor = opts.perVisitor ?? DEFAULT_VISITOR_LIMITS.perVisitor;
  const perIp = opts.perIp ?? DEFAULT_VISITOR_LIMITS.perIp;
  const sessionsPerIp = opts.sessionsPerIp ?? DEFAULT_VISITOR_LIMITS.sessionsPerIp;
  const key = (kind: string, id: string) => `${opts.prefix}:visitor-limits:${kind}:${id}`;

  async function hit(...keys: string[]): Promise<number[]> {
    const tx = opts.valkey.multi();
    for (const k of keys) tx.incr(k).pexpire(k, windowMs, "NX");
    const replies = (await tx.exec()) ?? [];
    const counts: number[] = [];
    for (let i = 0; i < replies.length; i += 2) {
      const [err, value] = replies[i] ?? [];
      if (err) throw err;
      counts.push(Number(value));
    }
    return counts;
  }

  return {
    async allowMessage(visitorHash, ip) {
      const [visitor = 0, byIp = 0] = await hit(key("visitor", visitorHash), key("ip", ip));
      return visitor <= perVisitor && byIp <= perIp;
    },
    async allowSession(ip) {
      const [count = 0] = await hit(key("session-ip", ip));
      return count <= sessionsPerIp;
    },
  };
}
