import type { CopilotTool } from "./types.ts";

/**
 * Catálogo de ferramentas do Copiloto (P8-2/P8-3), o mesmo do MCP `/api/mcp` (P8-11). O T2
 * preenche; o runtime (T1) o usa em processo, com as mesmas regras de risco.
 */
export const copilotCatalog: CopilotTool[] = [];
