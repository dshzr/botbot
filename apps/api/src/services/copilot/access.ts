/**
 * P8-12: o Copiloto só funciona depois que o dono o ativa. A ativação é a credencial interna
 * `kind:"copilot"` (só hash, ligada a userId e workspaceId), que é do T2 (tabela + `/api/mcp`).
 *
 * Este contrato separa as rotas e o runtime (T1) do armazenamento (T2): o T2 entrega a
 * implementação no banco; até lá vale a de memória (perde o estado ao reiniciar).
 */
export type CopilotAccessStatus = { enabled: boolean; enabledAt: Date | null };

export type CopilotAccess = {
  status(workspaceId: string, userId: string): Promise<CopilotAccessStatus>;
  /** Cria (ou mantém) a credencial ativa. Idempotente. */
  enable(workspaceId: string, userId: string): Promise<CopilotAccessStatus>;
  /** Revoga na hora. Idempotente. */
  disable(workspaceId: string, userId: string): Promise<void>;
};

/** Implementação provisória em memória (testes e até o T2 entrar). */
export function memoryCopilotAccess(now: () => Date = () => new Date()): CopilotAccess {
  const active = new Map<string, Date>();
  const key = (w: string, u: string) => `${w}:${u}`;
  return {
    status: async (w, u) => {
      const at = active.get(key(w, u)) ?? null;
      return { enabled: at !== null, enabledAt: at };
    },
    enable: async (w, u) => {
      const k = key(w, u);
      if (!active.has(k)) active.set(k, now());
      return { enabled: true, enabledAt: active.get(k) ?? null };
    },
    disable: async (w, u) => {
      active.delete(key(w, u));
    },
  };
}
