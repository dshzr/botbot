import { type AttendantConfig, AttendantConfigSchema, defaultAttendantConfig } from "@botbot/core";
import {
  type AttendantPatch,
  type attendants,
  type attendantVersions,
  type Db,
  type DbExecutor,
  scoped,
} from "@botbot/db";

type AttendantRow = typeof attendants.$inferSelect;
type VersionRow = typeof attendantVersions.$inferSelect;

export type AttendantDetail = {
  attendant: AttendantRow;
  config: AttendantConfig;
  version: VersionRow;
};

/** Campos da config que são listas de texto: entradas em branco são descartadas, não rejeitadas. */
const STRING_LIST_PATHS: readonly (readonly string[])[] = [
  ["safety", "handoff", "keywords"],
  ["safety", "forbiddenTopics"],
  ["tools", "connectorToolIds"],
  ["knowledge", "faqIds"],
  ["inboxes", "inboxIds"],
];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Apara e descarta entradas vazias das listas de texto antes de validar (o formulário manda
 * linhas em branco). Itens que não são texto ficam como estão para a validação apontar.
 */
export function normalizeConfigInput(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const out = structuredClone(input);
  for (const path of STRING_LIST_PATHS) {
    let node: unknown = out;
    for (const key of path.slice(0, -1)) node = isRecord(node) ? node[key] : undefined;
    const last = path[path.length - 1] as string;
    if (!isRecord(node) || !Array.isArray(node[last])) continue;
    node[last] = (node[last] as unknown[])
      .map((item) => (typeof item === "string" ? item.trim() : item))
      .filter((item) => item !== "");
  }
  return out;
}

/** Config gravada → config válida atual (aplica padrões de campos novos). */
export function parseStoredConfig(raw: unknown): AttendantConfig {
  return AttendantConfigSchema.parse(raw);
}

/**
 * Todas as ferramentas de conector existem e são deste workspace? Id repetido conta uma vez;
 * id que não é UUID, inexistente ou de outro workspace → `false`. Desabilitada vale (só não
 * é oferecida no turno).
 */
export async function ownsConnectorTools(
  db: DbExecutor,
  workspaceId: string,
  ids: readonly string[],
): Promise<boolean> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return true;
  const found = await scoped(db, workspaceId).connectorTools.getMany(wanted);
  return found.length === wanted.length;
}

export class NotFoundError extends Error {
  override name = "NotFoundError";
}

/**
 * Grava a próxima versão (N+1) e aponta o atendente para ela, com `patch` opcional nos
 * campos do atendente. Precisa rodar numa transação: a linha do atendente fica travada até o
 * fim, então duas gravações simultâneas nunca disputam o mesmo número.
 */
async function appendVersion(
  tx: DbExecutor,
  workspaceId: string,
  attendantId: string,
  config: AttendantConfig,
  userId: string,
  patch: Omit<AttendantPatch, "currentVersionId"> = {},
): Promise<AttendantDetail> {
  const sc = scoped(tx, workspaceId);
  const locked = await sc.attendants.getForUpdate(attendantId);
  if (!locked) throw new NotFoundError("atendente não encontrado");
  const [latest] = await sc.attendantVersions.listFor(attendantId);
  const version = await sc.attendantVersions.insert({
    attendantId,
    number: (latest?.number ?? 0) + 1,
    config,
    createdBy: userId,
  });
  const attendant = await sc.attendants.update(attendantId, {
    ...patch,
    currentVersionId: version.id,
  });
  if (!attendant) throw new NotFoundError("atendente não encontrado");
  return { attendant, config, version };
}

export function attendantService(db: Db, workspaceId: string) {
  const sc = scoped(db, workspaceId);

  return {
    list: async (q?: string) => {
      const rows = await sc.attendants.list();
      const term = q?.trim().toLocaleLowerCase("pt-BR");
      return term ? rows.filter((r) => r.name.toLocaleLowerCase("pt-BR").includes(term)) : rows;
    },

    exists: async (id: string) => (await sc.attendants.get(id)) !== null,

    /** Atendente com a config da versão atual; de outro workspace → null. */
    get: async (id: string): Promise<AttendantDetail | null> => {
      const attendant = await sc.attendants.get(id);
      if (!attendant) return null;
      if (!attendant.currentVersionId) throw new Error("atendente sem versão atual");
      const version = await sc.attendantVersions.get(attendant.currentVersionId);
      if (!version || version.attendantId !== attendant.id) {
        throw new Error("versão atual do atendente não encontrada");
      }
      return { attendant, config: parseStoredConfig(version.config), version };
    },

    /** Cria com a config padrão e a versão 1, numa transação. */
    create: (name: string, userId: string) =>
      db.transaction(async (tx) => {
        const row = await scoped(tx, workspaceId).attendants.insert({ name });
        return appendVersion(tx, workspaceId, row.id, defaultAttendantConfig(name), userId);
      }),

    /** Nova versão com `config` (já validada) e os campos do atendente em `patch`. */
    update: (
      id: string,
      config: AttendantConfig,
      userId: string,
      patch: Omit<AttendantPatch, "currentVersionId">,
    ) => db.transaction((tx) => appendVersion(tx, workspaceId, id, config, userId, patch)),

    versions: (id: string) => sc.attendantVersions.listFor(id),

    /** Nova versão com a config de `versionId` (que precisa ser deste atendente). */
    restore: (id: string, versionId: string, userId: string) =>
      db.transaction(async (tx) => {
        const old = await scoped(tx, workspaceId).attendantVersions.get(versionId);
        if (!old || old.attendantId !== id) throw new NotFoundError("versão não encontrada");
        return appendVersion(tx, workspaceId, id, parseStoredConfig(old.config), userId);
      }),

    remove: (id: string) => sc.attendants.remove(id),

    /** Ação em lote; ids de outro workspace são ignorados. Devolve quantos foram afetados. */
    bulk: (ids: string[], action: "pause" | "activate" | "delete") =>
      db.transaction(async (tx) => {
        const txs = scoped(tx, workspaceId);
        let affected = 0;
        for (const id of new Set(ids)) {
          const row =
            action === "delete"
              ? await txs.attendants.remove(id)
              : await txs.attendants.update(id, {
                  status: action === "pause" ? "paused" : "active",
                });
          if (row) affected++;
        }
        return affected;
      }),
  };
}
