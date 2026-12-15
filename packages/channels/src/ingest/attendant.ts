import { type AttendantConfig, AttendantConfigSchema } from "@botbot/core";
import type { attendants, attendantVersions, Scoped } from "@botbot/db";

export type LoadedAttendant = {
  attendant: typeof attendants.$inferSelect;
  version: typeof attendantVersions.$inferSelect;
  config: AttendantConfig;
};

/** Atendente com a config da versão atual (padrões aplicados); ausente ou sem versão → null. */
export async function loadAttendant(
  s: Scoped,
  attendantId: string | null,
): Promise<LoadedAttendant | null> {
  if (!attendantId) return null;
  const attendant = await s.attendants.get(attendantId);
  if (!attendant?.currentVersionId) return null;
  const version = await s.attendantVersions.get(attendant.currentVersionId);
  if (!version || version.attendantId !== attendant.id) return null;
  const parsed = AttendantConfigSchema.safeParse(version.config);
  if (!parsed.success) return null;
  return { attendant, version, config: parsed.data };
}
