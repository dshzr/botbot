import type { MasterKeys } from "@botbot/core";
import {
  type Db,
  getWhatsappInbox,
  type InboxConfig,
  type inboxes,
  scoped,
  type WhatsappStatus,
} from "@botbot/db";
import { type EventType, publishEvent } from "@botbot/queue";
import type { ConnectionState } from "baileys";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { type PostgresAuthState, usePostgresAuthState } from "./auth-state.ts";
import type { CreateSocket, WaSocket } from "./socket-factory.ts";

/** Esperas entre tentativas de reconexão; depois da última, repete a última. */
export const RECONNECT_BACKOFF_MS = [1000, 2000, 5000, 15_000, 60_000] as const;

/** Códigos do `lastDisconnect` (os de `DisconnectReason` do Baileys que o serviço trata). */
export const CLOSE_CODES = {
  loggedOut: 401,
  /** O WhatsApp recusou a conta: é como o banimento chega (`<failure reason="403">`). */
  forbidden: 403,
  /** Conta suspensa/paga pendente: também tratado como banimento. */
  paymentRequired: 402,
  connectionReplaced: 440,
  restartRequired: 515,
} as const;

export const REASONS = {
  loggedOut: "O WhatsApp foi desconectado pelo celular. Conecte de novo para voltar a atender.",
  banned:
    "O WhatsApp bloqueou este número. Fale com o suporte do WhatsApp antes de conectar de novo.",
  replaced: "A sessão foi aberta em outro lugar. Conecte de novo para voltar a atender.",
  qrExpired: "O QR code expirou sem ser lido. Conecte de novo para gerar outro.",
  sameNumber: "Este número já está conectado em outra caixa",
} as const;

export type Timers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type SessionManagerDeps = {
  db: Db;
  keys: MasterKeys;
  valkey: Pick<Redis, "publish">;
  eventsChannel: string;
  createSocket: CreateSocket;
  log: Logger;
  /** Relógio injetável (os testes usam um falso). */
  timers?: Timers;
};

type Inbox = typeof inboxes.$inferSelect;

type Session = {
  inboxId: string;
  workspaceId: string;
  auth: PostgresAuthState;
  socket: WaSocket | null;
  /** Cada socket novo ganha uma geração; eventos de um socket antigo são ignorados. */
  generation: number;
  status: WhatsappStatus;
  phone: string | null;
  attempt: number;
  timer: unknown;
  pairingPhone: string | null;
  pairingRequested: boolean;
  /** Fila dos eventos do socket: um de cada vez, na ordem. */
  chain: Promise<void>;
};

/** `5511999998888:12@s.whatsapp.net` → `+5511999998888`. */
export function phoneFromJid(jid: string | undefined): string | null {
  const user = jid?.split("@")[0]?.split(":")[0];
  return user && /^\d{8,15}$/.test(user) ? `+${user}` : null;
}

function closeCode(update: Partial<ConnectionState>): number | undefined {
  const err = update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined;
  return err?.output?.statusCode;
}

/**
 * Sessões do Baileys, uma por caixa `whatsapp_qr`, mantidas neste processo. Escreve o status da
 * conexão em `inboxes.config` (`status`, `phone`, `displayName`, `statusReason`) e publica
 * `whatsapp.qr`, `whatsapp.pairing_code` e `inbox.updated`.
 */
export class SessionManager {
  private readonly sessions = new Map<string, Session>();
  private readonly timers: Timers;

  constructor(private readonly deps: SessionManagerDeps) {
    this.timers = deps.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
  }

  /**
   * Liga a sessão da caixa (troca o socket se já existir). Sem sessão gravada, o WhatsApp manda
   * QR codes; com `pairingPhone` (E.164), pede o código de pareamento no lugar do QR.
   * Devolve `false` se a caixa não é `whatsapp_qr` ativa.
   */
  async start(inboxId: string, opts: { pairingPhone?: string } = {}): Promise<boolean> {
    const ref = await getWhatsappInbox(this.deps.db, inboxId);
    if (!ref) return false;
    const previous = this.sessions.get(inboxId);
    if (previous) this.shutdownSocket(previous);
    const auth = await usePostgresAuthState(
      { db: this.deps.db, keys: this.deps.keys, workspaceId: ref.workspaceId },
      inboxId,
    );
    const session: Session = {
      inboxId,
      workspaceId: ref.workspaceId,
      auth,
      socket: null,
      generation: previous?.generation ?? 0,
      status: previous?.status ?? "desconectado",
      phone: previous?.phone ?? null,
      attempt: 0,
      timer: undefined,
      pairingPhone: opts.pairingPhone ? opts.pairingPhone.replace(/\D/g, "") : null,
      pairingRequested: false,
      chain: Promise.resolve(),
    };
    this.sessions.set(inboxId, session);
    this.connect(session);
    return true;
  }

  /** Desliga a conexão (a sessão gravada fica; `connect` religa sem QR). */
  async stop(inboxId: string): Promise<void> {
    const session = this.sessions.get(inboxId);
    if (session) {
      this.shutdownSocket(session);
      this.sessions.delete(inboxId);
      await session.chain;
      await this.setStatus(session, { status: "desconectado", statusReason: null });
      return;
    }
    const ref = await getWhatsappInbox(this.deps.db, inboxId);
    if (ref)
      await this.writeConfig(ref.workspaceId, inboxId, {
        status: "desconectado",
        statusReason: null,
      });
  }

  /** Sai do WhatsApp (o aparelho some da lista do celular) e apaga a sessão da caixa. */
  async logout(inboxId: string): Promise<void> {
    const session = this.sessions.get(inboxId);
    let workspaceId = session?.workspaceId;
    if (session) {
      const socket = session.socket;
      this.shutdownSocket(session, { skipEnd: true });
      this.sessions.delete(inboxId);
      if (socket) {
        try {
          await socket.logout();
        } catch (err) {
          this.deps.log.warn({ inboxId, errorType: errName(err) }, "logout do whatsapp falhou");
        }
        socket.end(undefined);
      }
      await session.chain;
    } else {
      workspaceId = (await getWhatsappInbox(this.deps.db, inboxId))?.workspaceId;
    }
    if (!workspaceId) return;
    await scoped(this.deps.db, workspaceId).whatsappAuth.clear(inboxId);
    await this.writeConfig(workspaceId, inboxId, {
      status: "desconectado",
      statusReason: null,
      phone: null,
      displayName: null,
    });
  }

  /** Status em memória da caixa (`null` = sem sessão neste processo). */
  status(inboxId: string): WhatsappStatus | null {
    return this.sessions.get(inboxId)?.status ?? null;
  }

  /** Espera os eventos de socket já recebidos terminarem de ser tratados. */
  async idle(): Promise<void> {
    let pending = [...this.sessions.values()].map((s) => s.chain);
    while (pending.length > 0) {
      await Promise.all(pending);
      const next = [...this.sessions.values()].map((s) => s.chain);
      pending = next.filter((c) => !pending.includes(c));
    }
  }

  /** Encerra todos os sockets sem mexer no status gravado (desligar o serviço). */
  async closeAll(): Promise<void> {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    for (const s of all) this.shutdownSocket(s);
    await Promise.all(all.map((s) => s.chain));
  }

  // --- interno ---

  private connect(session: Session): void {
    session.timer = undefined;
    const generation = ++session.generation;
    const socket = this.deps.createSocket({ auth: session.auth.state, log: this.deps.log });
    session.socket = socket;
    socket.ev.on("creds.update", () => {
      if (generation !== session.generation) return;
      this.enqueue(session, () => session.auth.saveCreds());
    });
    socket.ev.on("connection.update", (update) => {
      if (generation !== session.generation) return;
      this.enqueue(session, () => this.onUpdate(session, generation, socket, update));
    });
  }

  private enqueue(session: Session, work: () => Promise<void>): void {
    session.chain = session.chain.then(work).catch((err) => {
      this.deps.log.error(
        { inboxId: session.inboxId, errorType: errName(err) },
        "erro na sessão do whatsapp",
      );
    });
  }

  private isCurrent(session: Session, generation: number): boolean {
    return this.sessions.get(session.inboxId) === session && session.generation === generation;
  }

  private async onUpdate(
    session: Session,
    generation: number,
    socket: WaSocket,
    update: Partial<ConnectionState>,
  ): Promise<void> {
    if (!this.isCurrent(session, generation)) return;
    if (update.qr) {
      if (session.pairingPhone) {
        if (!session.pairingRequested) {
          session.pairingRequested = true;
          const code = await socket.requestPairingCode(session.pairingPhone);
          await this.publish(session.workspaceId, "whatsapp.pairing_code", {
            inboxId: session.inboxId,
            code,
          });
        }
      } else {
        await this.publish(session.workspaceId, "whatsapp.qr", {
          inboxId: session.inboxId,
          qr: update.qr,
        });
      }
      await this.setStatus(session, { status: "aguardando_leitura", statusReason: null });
      return;
    }
    if (update.connection === "open") return this.onOpen(session, socket);
    if (update.connection === "close") return this.onClose(session, update);
  }

  private async onOpen(session: Session, socket: WaSocket): Promise<void> {
    const phone = phoneFromJid(socket.user?.id);
    const displayName = socket.user?.name ?? socket.user?.notify ?? null;
    const taken =
      phone !== null &&
      [...this.sessions.values()].some(
        (s) => s !== session && s.status === "conectado" && s.phone === phone,
      );
    if (taken) {
      // Duas caixas no mesmo número responderiam em dobro: a segunda sai e perde a sessão.
      this.shutdownSocket(session, { skipEnd: true });
      this.sessions.delete(session.inboxId);
      try {
        await socket.logout();
      } catch (err) {
        this.deps.log.warn(
          { inboxId: session.inboxId, errorType: errName(err) },
          "logout do número repetido falhou",
        );
      }
      socket.end(undefined);
      await session.auth.clear();
      await this.setStatus(session, {
        status: "desconectado",
        statusReason: REASONS.sameNumber,
        phone: null,
        displayName: null,
      });
      return;
    }
    session.attempt = 0;
    session.phone = phone;
    session.pairingPhone = null;
    await this.setStatus(session, { status: "conectado", statusReason: null, phone, displayName });
  }

  private async onClose(session: Session, update: Partial<ConnectionState>): Promise<void> {
    const code = closeCode(update);
    session.socket = null;
    if (code === CLOSE_CODES.restartRequired) {
      // Pedido normal do WhatsApp logo depois do pareamento: abre outro socket já.
      this.connect(session);
      return;
    }
    if (code === CLOSE_CODES.loggedOut) {
      return this.end(session, { status: "desconectado", statusReason: REASONS.loggedOut }, true);
    }
    if (code === CLOSE_CODES.forbidden || code === CLOSE_CODES.paymentRequired) {
      return this.end(session, { status: "banido", statusReason: REASONS.banned }, true);
    }
    if (code === CLOSE_CODES.connectionReplaced) {
      return this.end(session, { status: "desconectado", statusReason: REASONS.replaced }, false);
    }
    if (!session.auth.state.creds.registered && !session.auth.state.creds.me) {
      // Ninguém leu o QR: não fica gerando QR para sempre.
      return this.end(session, { status: "desconectado", statusReason: REASONS.qrExpired }, true);
    }
    const delay =
      RECONNECT_BACKOFF_MS[Math.min(session.attempt, RECONNECT_BACKOFF_MS.length - 1)] ?? 60_000;
    session.attempt += 1;
    this.deps.log.info({ inboxId: session.inboxId, code, delay }, "whatsapp caiu; religando");
    await this.setStatus(session, { status: "reconectando", statusReason: null });
    if (!this.sessions.has(session.inboxId)) return;
    session.timer = this.timers.setTimeout(() => {
      if (this.sessions.get(session.inboxId) === session) this.connect(session);
    }, delay);
  }

  /** Para de tentar; com `wipe`, apaga a sessão gravada (deslogado, banido, QR expirado). */
  private async end(
    session: Session,
    fields: { status: WhatsappStatus; statusReason: string },
    wipe: boolean,
  ): Promise<void> {
    this.sessions.delete(session.inboxId);
    this.shutdownSocket(session);
    if (wipe) await session.auth.clear();
    this.deps.log.warn({ inboxId: session.inboxId, status: fields.status }, "whatsapp encerrado");
    await this.setStatus(session, fields);
  }

  private shutdownSocket(session: Session, opts: { skipEnd?: boolean } = {}): void {
    if (session.timer !== undefined) this.timers.clearTimeout(session.timer);
    session.timer = undefined;
    session.generation += 1;
    const socket = session.socket;
    session.socket = null;
    if (socket && !opts.skipEnd) {
      try {
        socket.end(undefined);
      } catch {
        // socket já fechado
      }
    }
  }

  private async setStatus(
    session: Session,
    fields: Partial<Pick<InboxConfig, "status" | "statusReason" | "phone" | "displayName">>,
  ): Promise<void> {
    if (fields.status) session.status = fields.status;
    if (fields.phone !== undefined) session.phone = fields.phone;
    await this.writeConfig(session.workspaceId, session.inboxId, fields);
  }

  private async writeConfig(
    workspaceId: string,
    inboxId: string,
    fields: Partial<InboxConfig>,
  ): Promise<void> {
    const s = scoped(this.deps.db, workspaceId);
    const current = await s.inboxes.get(inboxId);
    if (!current) return;
    const changed = Object.entries(fields).some(
      ([k, v]) => (current.config[k] ?? null) !== (v ?? null),
    );
    if (!changed) return;
    const row = await s.inboxes.mergeConfig(inboxId, fields);
    if (row) await this.publish(workspaceId, "inbox.updated", { inbox: toInbox(row) });
  }

  private async publish(
    workspaceId: string,
    type: EventType,
    payload: Record<string, unknown>,
  ): Promise<void> {
    try {
      await publishEvent(this.deps.valkey, { type, workspaceId, payload }, this.deps.eventsChannel);
    } catch (err) {
      this.deps.log.warn({ errorType: errName(err), type }, "evento não publicado");
    }
  }
}

function toInbox(inbox: Inbox) {
  const { workspaceId: _w, ...rest } = inbox;
  return rest;
}

function errName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}
