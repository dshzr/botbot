import type { z } from "zod";

/**
 * Contrato do catálogo do Copiloto (Plano 8, P8-2/P8-11). O T2 implementa as ferramentas em
 * `catalog.ts`; o runtime do Copiloto (T1) e o MCP do Botbot (`/api/mcp`) usam o mesmo catálogo.
 *
 * - `leitura`: só lê. MCP: `readOnlyHint: true`.
 * - `escrita`: cria ou edita; roda direto e o chat mostra um cartão com link.
 * - `confirmar`: apagar, desconectar/encerrar WhatsApp, mandar mensagem a cliente, trocar atendente ou
 *   público de caixa conectada. O runtime cria a pendência e pausa ANTES de chamar `run`; no MCP
 *   externo exige `confirmar: true` (`destructiveHint: true`).
 *
 * `perguntar_ao_dono` e `pedir_segredo` são do runtime, não entram no catálogo.
 */
export type CopilotToolRisk = "leitura" | "escrita" | "confirmar";

export type CopilotInjectResult = { status: number; json: unknown };

export type CopilotToolCtx = {
  /**
   * Chama uma rota do próprio painel por `app.inject`, com a sessão (cookie + CSRF) do usuário dono.
   * Valem as mesmas validações, isolamento de workspace, papéis e logs. Nunca fale com o banco.
   */
  inject(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    body?: unknown,
  ): Promise<CopilotInjectResult>;
  workspaceId: string;
  /** Fio do Copiloto; `null` quando a chamada vem do MCP externo. */
  threadId: string | null;
  /**
   * Fetch para a internet (P9-1, `ler_site`): sempre o fetch protegido (sem IP privado nem
   * metadados). Ausente → a ferramenta usa o estrito padrão. Só os testes liberam endereços locais.
   */
  webFetch?: typeof fetch;
};

export type CopilotToolOk = { ok: true; summary: string; link?: string; data?: unknown };
export type CopilotToolErr = { ok: false; erro: string; mensagem: string };
export type CopilotToolResult = CopilotToolOk | CopilotToolErr;

export type CopilotTool<S extends z.ZodTypeAny = z.ZodTypeAny> = {
  /** snake_case, único no catálogo (vira nome de ferramenta MCP). */
  name: string;
  description: string;
  /** Objeto zod; o runtime valida os argumentos antes de `run`. */
  inputSchema: S;
  risk: CopilotToolRisk;
  /**
   * Só para `confirmar` (opcional, recomendado): frase curta do efeito, mostrada no cartão de
   * confirmação e na resposta `confirmacao_necessaria` do MCP. Ex.: "Apagar o atendente Pizzaria".
   */
  describeEffect?: (args: z.output<S>) => string;
  run(ctx: CopilotToolCtx, args: z.output<S>): Promise<CopilotToolResult>;
};

/** Infere o tipo de `args` a partir do `inputSchema` e devolve a ferramenta para o catálogo. */
export function defineCopilotTool<S extends z.ZodTypeAny>(tool: CopilotTool<S>): CopilotTool {
  return tool as unknown as CopilotTool;
}
