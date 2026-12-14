import type { BotTool, ChatMessage } from "@botbot/agent";
import { neutralizeDelimiters } from "@botbot/agent";
import type { AttendantConfig } from "@botbot/core";
import type { DbExecutor } from "@botbot/db";
import { z } from "zod";
import { type Embedder, EmbeddingError } from "./embedder.ts";
import { type SearchHit, searchKnowledge } from "./search.ts";

export const FAQ_UNAVAILABLE_WARNING = "busca no FAQ indisponível";
export const FAQ_TOOL_NAME = "buscar_faq";
const TOOL_LIMIT = 6;

export type TurnKnowledge = {
  extraContext: string[];
  tools: Record<string, BotTool>;
  hits: SearchHit[];
  warning: string | null;
};

/** `[<fonte>, p. <página>] <texto>`: o formato de cada trecho dado ao modelo. */
function formatSnippet(hit: SearchHit): string {
  const label = [hit.sourceTitle ?? hit.title, hit.page != null ? `p. ${hit.page}` : null]
    .filter((p): p is string => !!p)
    .join(", ");
  return label ? `[${label}] ${hit.text}` : hit.text;
}

/**
 * Trechos do FAQ para o turno: busca automática com o texto das mensagens novas e, se o
 * atendente permitir, a ferramenta `buscar_faq`. Atendente sem FAQ não toca no embedder.
 * Falha da busca nunca lança: vira `warning` e a ferramenta devolve `{ erro }`.
 * `embedder: null` significa que não foi possível montá-lo (tratado como falha da busca).
 */
export async function prepareKnowledge(
  deps: {
    db: DbExecutor;
    workspaceId: string;
    embedder: Embedder | null;
    /** Log de falhas da busca (só tipo/código do erro, nunca corpo nem chave). */
    log?: { warn: (obj: Record<string, unknown>, msg: string) => void };
    /** Cancela a busca (desconexão do cliente ou tempo esgotado). */
    signal?: AbortSignal;
  },
  input: { config: AttendantConfig; incoming: ChatMessage[] },
): Promise<TurnKnowledge> {
  const faqIds = input.config.knowledge.faqIds;
  if (faqIds.length === 0) return { extraContext: [], tools: {}, hits: [], warning: null };

  const { embedder } = deps;
  const search = (query: string, limit?: number) => {
    if (!embedder) throw new Error("embedder indisponível");
    return searchKnowledge(
      {
        db: deps.db,
        workspaceId: deps.workspaceId,
        embedder,
        ...(deps.signal ? { signal: deps.signal } : {}),
      },
      { faqIds, query, ...(limit !== undefined ? { limit } : {}) },
    );
  };

  const logFailure = (err: unknown) =>
    deps.log?.warn(
      {
        errorType: err instanceof Error ? err.name : typeof err,
        ...(err instanceof EmbeddingError ? { code: err.code } : {}),
        ...(err instanceof EmbeddingError && err.statusCode !== undefined
          ? { status: err.statusCode }
          : {}),
      },
      "busca no FAQ falhou",
    );

  const incomingText = input.incoming.map((m) => m.text).join("\n");
  let hits: SearchHit[] = [];
  let warning: string | null = null;
  try {
    hits = await search(incomingText);
  } catch (err) {
    logFailure(err);
    warning = FAQ_UNAVAILABLE_WARNING;
  }

  const tools: Record<string, BotTool> = {};
  if (input.config.tools.builtin.searchFaq) {
    tools[FAQ_TOOL_NAME] = {
      description:
        "Busca trechos no FAQ da empresa. Use quando precisar de um fato que não está nos trechos de referência.",
      inputSchema: z.object({
        consulta: z
          .string()
          .max(1000)
          .optional()
          .describe("o que procurar; padrão: a pergunta do contato"),
      }),
      async execute(raw) {
        const consulta = (raw as { consulta?: string } | null)?.consulta?.trim() || incomingText;
        try {
          const found = await search(consulta, TOOL_LIMIT);
          // Conteúdo externo: os delimitadores também são neutralizados na saída da ferramenta.
          return found.map((h) => ({
            trecho: neutralizeDelimiters(h.text),
            fonte: neutralizeDelimiters(h.sourceTitle ?? h.title ?? ""),
          }));
        } catch (err) {
          logFailure(err);
          return { erro: "busca indisponível" };
        }
      },
    };
  }

  return { extraContext: hits.map(formatSnippet), tools, hits, warning };
}
