import { decryptSecret, encryptSecret, type MasterKeys } from "@botbot/core";
import { type Db, scoped, WHATSAPP_CREDS_KEY } from "@botbot/db";
import {
  type AuthenticationCreds,
  type AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore,
} from "baileys";

export type AuthStateDeps = { db: Db; keys: MasterKeys; workspaceId: string };

export type PostgresAuthState = {
  state: AuthenticationState;
  /** Grava as credenciais atuais (ligar no evento `creds.update` do socket). */
  saveCreds(): Promise<void>;
  /** Apaga a sessão inteira da caixa: credenciais, chaves e mapeamento LID ↔ número. */
  clear(): Promise<void>;
};

type KeyType = keyof SignalDataTypeMap;

/** Linha de `whatsapp_auth` de uma chave do Signal: `<tipo>:<id>` (o `:` separa `sender-key` de `sender-key-memory`). */
const rowKey = (type: KeyType, id: string) => `${type}:${id}`;

/**
 * Estado de autenticação do Baileys sobre `whatsapp_auth` (contrato `AuthenticationState` da
 * versão instalada: `creds` + `SignalKeyStore` com `get`/`set` e, opcionais, `list`/`listIds`).
 * Cada valor vira JSON com o `BufferJSON` do Baileys e é cifrado com AES-256-GCM
 * (`encryptSecret`, a mesma das chaves de provedor). O mapeamento LID ↔ número é o tipo
 * `lid-mapping` do próprio key store, então mora na mesma tabela.
 */
export async function usePostgresAuthState(
  deps: AuthStateDeps,
  inboxId: string,
): Promise<PostgresAuthState> {
  const repo = scoped(deps.db, deps.workspaceId).whatsappAuth;
  const seal = (value: unknown) =>
    encryptSecret(JSON.stringify(value, BufferJSON.replacer), deps.keys);
  const open = (blob: string): unknown =>
    JSON.parse(decryptSecret(blob, deps.keys), BufferJSON.reviver);
  const revive = <T extends KeyType>(type: T, value: unknown): SignalDataTypeMap[T] =>
    (type === "app-state-sync-key"
      ? proto.Message.AppStateSyncKeyData.fromObject(value as object)
      : value) as SignalDataTypeMap[T];

  const [saved] = await repo.get(inboxId, [WHATSAPP_CREDS_KEY]);
  const creds: AuthenticationCreds = saved
    ? (open(saved.valueEncrypted) as AuthenticationCreds)
    : initAuthCreds();

  async function* listIds<T extends KeyType>(type: T): AsyncIterable<string> {
    const prefix = `${type}:`;
    for (const key of await repo.listKeys(inboxId, prefix)) yield key.slice(prefix.length);
  }

  const keys: SignalKeyStore = {
    get: async <T extends KeyType>(type: T, ids: string[]) => {
      const rows = await repo.get(
        inboxId,
        ids.map((id) => rowKey(type, id)),
      );
      const prefix = `${type}:`;
      const out: { [id: string]: SignalDataTypeMap[T] } = {};
      for (const row of rows) {
        out[row.key.slice(prefix.length)] = revive(type, open(row.valueEncrypted));
      }
      return out;
    },
    set: async (data: SignalDataSet) => {
      const writes: { key: string; valueEncrypted: string }[] = [];
      const deletions: string[] = [];
      for (const type of Object.keys(data) as KeyType[]) {
        for (const [id, value] of Object.entries(data[type] ?? {})) {
          if (value) writes.push({ key: rowKey(type, id), valueEncrypted: seal(value) });
          else deletions.push(rowKey(type, id));
        }
      }
      await repo.upsert(inboxId, writes);
      await repo.remove(inboxId, deletions);
    },
    listIds,
    list: async function* <T extends KeyType>(type: T) {
      const ids: string[] = [];
      for await (const id of listIds(type)) ids.push(id);
      const prefix = `${type}:`;
      const rows = await repo.get(
        inboxId,
        ids.map((id) => rowKey(type, id)),
      );
      for (const row of rows) {
        yield [row.key.slice(prefix.length), revive(type, open(row.valueEncrypted))] as const;
      }
    },
  };

  return {
    state: { creds, keys },
    saveCreds: () =>
      repo.upsert(inboxId, [{ key: WHATSAPP_CREDS_KEY, valueEncrypted: seal(creds) }]),
    clear: async () => {
      await repo.clear(inboxId);
    },
  };
}
