import type { AttendantConfig } from "@botbot/core";
import { z } from "zod";
import type { BotTool } from "./types.ts";

export const HANDOFF_TOOL = "passar_para_humano";
export const CLOSE_TOOL = "encerrar_conversa";

/** Estado que as ferramentas nativas alteram durante uma tentativa do turno. */
export type TurnFlags = { handoff: { reason: string } | null; close: boolean };

/** Ferramentas nativas habilitadas em `config.tools.builtin` (`buscar_faq` chega no Plano 2). */
export function builtinTools(config: AttendantConfig, flags: TurnFlags): Record<string, BotTool> {
  const tools: Record<string, BotTool> = {};
  if (config.tools.builtin.handoff) {
    tools[HANDOFF_TOOL] = {
      description:
        "Transfere a conversa para uma pessoa da equipe. Use quando o contato pedir para falar com uma pessoa, quando você não souber a resposta ou quando o assunto fugir do atendimento.",
      inputSchema: z.object({
        motivo: z.string().optional().describe("Motivo curto da transferência."),
      }),
      execute: async (input) => {
        const motivo = (input as { motivo?: string }).motivo?.trim();
        flags.handoff = { reason: motivo || "pedido_do_atendente" };
        return { ok: true };
      },
    };
  }
  if (config.tools.builtin.closeConversation) {
    tools[CLOSE_TOOL] = {
      description:
        "Encerra a conversa. Use só quando o contato se despedir ou disser que não precisa de mais nada.",
      inputSchema: z.object({}),
      execute: async () => {
        flags.close = true;
        return { ok: true };
      },
    };
  }
  return tools;
}
