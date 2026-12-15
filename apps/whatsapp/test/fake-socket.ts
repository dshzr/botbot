import { EventEmitter } from "node:events";
import type { AuthenticationState, BaileysEventMap, ConnectionState, Contact } from "baileys";
import type { CreateSocket, WaSocket } from "../src/socket-factory.ts";

/** Erro como o Baileys põe em `lastDisconnect.error` (um `Boom` com `output.statusCode`). */
export function closeError(statusCode: number): Error {
  return Object.assign(new Error(`fechado ${statusCode}`), { output: { statusCode } });
}

/** Socket falso: emite os mesmos eventos do Baileys e anota as chamadas. Nunca abre rede. */
export class FakeSocket implements WaSocket {
  private readonly emitter = new EventEmitter();
  user: Contact | undefined;
  pairingRequests: string[] = [];
  loggedOut = false;
  ended = false;
  /** Conexão caiu (o Baileys não reabre um socket fechado). */
  closed = false;

  constructor(readonly auth: AuthenticationState) {}

  ev = {
    on: <K extends keyof BaileysEventMap>(
      event: K,
      listener: (arg: BaileysEventMap[K]) => void,
    ) => {
      this.emitter.on(event, listener);
    },
  };

  async requestPairingCode(phone: string): Promise<string> {
    this.pairingRequests.push(phone);
    return "ABCD1234";
  }
  async logout(): Promise<void> {
    this.loggedOut = true;
  }
  end(): void {
    this.ended = true;
  }

  // --- simulação ---
  emit<K extends keyof BaileysEventMap>(event: K, arg: BaileysEventMap[K]): void {
    this.emitter.emit(event, arg);
  }
  qr(qr = "2@qr-falso"): void {
    this.emit("connection.update", { qr } as Partial<ConnectionState>);
  }
  /** Simula a leitura do QR: grava `me` nas credenciais (como o Baileys) e abre a conexão. */
  open(phone: string, name = "Loja"): void {
    const me = { id: `${phone.replace("+", "")}:3@s.whatsapp.net`, name };
    this.auth.creds.me = me;
    this.emit("creds.update", { me });
    this.user = me;
    this.emit("connection.update", { connection: "open" });
  }
  close(statusCode: number): void {
    this.closed = true;
    this.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: closeError(statusCode), date: new Date() },
    });
  }
}

/** Fábrica que guarda todos os sockets criados (o último é o atual). */
export function fakeFactory() {
  const sockets: FakeSocket[] = [];
  const create: CreateSocket = ({ auth }) => {
    const s = new FakeSocket(auth);
    sockets.push(s);
    return s;
  };
  return {
    create,
    sockets,
    last: () => {
      const s = sockets.at(-1);
      if (!s) throw new Error("nenhum socket criado");
      return s;
    },
  };
}

/** Relógio falso: anota as esperas e dispara quando o teste mandar. */
export function fakeClock() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const delays: number[] = [];
  let next = 1;
  return {
    delays,
    pendingCount: () => pending.size,
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = next++;
        pending.set(id, { fn, ms });
        delays.push(ms);
        return id;
      },
      clearTimeout: (h: unknown) => {
        pending.delete(h as number);
      },
    },
    /** Dispara todas as esperas pendentes. */
    fire: () => {
      const all = [...pending.values()];
      pending.clear();
      for (const t of all) t.fn();
    },
  };
}
