import { Queue } from "bullmq";
import { connectionFromUrl } from "./index.ts";

export const BACKUP_QUEUE = "backup";
/** Id do agendamento (e nome do job) do backup diário. */
export const BACKUP_SCHEDULER_ID = "backup-daily";

export type BackupQueue = Queue<Record<string, never>, unknown, typeof BACKUP_SCHEDULER_ID>;

/** `name` só muda em testes (fila própria, para não cruzar com um worker de dev). */
export function createBackupQueue(valkeyUrl: string, name = BACKUP_QUEUE): BackupQueue {
  return new Queue(name, { connection: connectionFromUrl(valkeyUrl) });
}

export interface BackupSchedule {
  enabled: boolean;
  /** Cron de 5 campos, por exemplo `0 3 * * *`. */
  cron: string;
  /** Fuso do cron, por exemplo `America/Sao_Paulo`. */
  tz: string;
}

/**
 * Liga ou desliga o backup diário. Ligado: cria ou atualiza o agendamento `backup-daily`
 * (idempotente, um só mesmo com vários workers). Desligado: remove um agendamento antigo.
 */
export async function scheduleDailyBackup(queue: BackupQueue, s: BackupSchedule): Promise<void> {
  if (!s.enabled) {
    await queue.removeJobScheduler(BACKUP_SCHEDULER_ID);
    return;
  }
  await queue.upsertJobScheduler(
    BACKUP_SCHEDULER_ID,
    { pattern: s.cron, tz: s.tz },
    {
      name: BACKUP_SCHEDULER_ID,
      data: {},
      // O resultado fica no log e no bucket; guarda só os últimos para consulta.
      opts: { removeOnComplete: 30, removeOnFail: 30 },
    },
  );
}
