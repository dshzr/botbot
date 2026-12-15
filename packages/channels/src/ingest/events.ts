import { type EventType, publishEvent } from "@botbot/queue";
import type { IngestDeps } from "./deps.ts";

/** Publica sem derrubar o fluxo: o evento é aviso de tela, o banco é a fonte da verdade. */
export async function emit(
  deps: Pick<IngestDeps, "valkey" | "eventsChannel" | "log">,
  workspaceId: string,
  type: EventType,
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    await publishEvent(deps.valkey, { type, workspaceId, payload }, deps.eventsChannel);
  } catch (err) {
    deps.log.warn(
      { errorType: err instanceof Error ? err.name : typeof err, type },
      "evento não publicado",
    );
  }
}
