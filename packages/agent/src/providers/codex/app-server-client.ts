import { type ChildProcess, spawn } from "node:child_process";
import type {
  ClientNotification,
  InitializeParams,
  InitializeResponse,
  ServerNotification,
  ServerRequest,
} from "./protocol/index.ts";
import type {
  GetAccountParams,
  GetAccountResponse,
  ModelListParams,
  ModelListResponse,
  ThreadStartParams,
  ThreadStartResponse,
  TurnInterruptParams,
  TurnStartParams,
  TurnStartResponse,
} from "./protocol/v2/index.ts";

/** Pedidos do cliente ao servidor que o Botbot usa: método → [parâmetros, resposta]. */
type Methods = {
  initialize: [InitializeParams, InitializeResponse];
  "account/read": [GetAccountParams, GetAccountResponse];
  "model/list": [ModelListParams, ModelListResponse];
  "thread/start": [ThreadStartParams, ThreadStartResponse];
  "turn/start": [TurnStartParams, TurnStartResponse];
  "turn/interrupt": [TurnInterruptParams, Record<string, never>];
};

type JsonRpcMessage = {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
};

export class AppServerError extends Error {
  override name = "AppServerError";
  readonly code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

export type AppServerHandlers = {
  onNotification(n: ServerNotification): void;
  /** Devolve o `result` do pedido do servidor, ou lança para responder com erro JSON-RPC. */
  onServerRequest(r: ServerRequest): unknown | Promise<unknown>;
};

export type AppServerOptions = {
  bin: string;
  args?: string[];
  env: Record<string, string>;
  cwd: string;
  handlers: AppServerHandlers;
};

const KILL_GRACE_MS = 2_000;

/** JSON-RPC por stdio (uma mensagem JSON por linha) com o processo `codex app-server`. */
export class AppServerClient {
  private readonly child: ChildProcess;
  private readonly pending = new Map<
    number,
    { resolve(v: unknown): void; reject(e: Error): void }
  >();
  private nextId = 0;
  private buffer = "";
  private exited = false;
  private readonly opts: AppServerOptions;
  readonly exit: Promise<void>;

  constructor(opts: AppServerOptions) {
    this.opts = opts;
    this.child = spawn(opts.bin, ["app-server", ...(opts.args ?? [])], {
      env: opts.env,
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.exit = new Promise<void>((resolve) => {
      this.child.once("exit", () => {
        this.exited = true;
        this.failAll(new AppServerError("o processo do Codex encerrou"));
        resolve();
      });
      this.child.once("error", (err) => {
        this.exited = true;
        this.failAll(new AppServerError(`falha ao iniciar o Codex: ${err.message}`));
        resolve();
      });
    });
    this.child.stdin?.on("error", () => {});
    this.child.stdout?.setEncoding("utf8");
    this.child.stdout?.on("data", (chunk: string) => this.onData(chunk));
  }

  request<M extends keyof Methods>(method: M, params: Methods[M][0]): Promise<Methods[M][1]> {
    return new Promise((resolve, reject) => {
      if (this.exited) return reject(new AppServerError("o processo do Codex encerrou"));
      const id = ++this.nextId;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ id, method, params });
    });
  }

  notify(n: ClientNotification): void {
    this.write({ method: n.method });
  }

  /** Encerra o processo (SIGTERM e, se não sair logo, SIGKILL) e espera ele terminar. */
  async close(): Promise<void> {
    if (!this.exited) {
      this.child.stdin?.end();
      this.child.kill("SIGTERM");
      const timer = setTimeout(() => this.child.kill("SIGKILL"), KILL_GRACE_MS);
      await this.exit;
      clearTimeout(timer);
    }
  }

  private write(msg: Record<string, unknown>): void {
    if (this.exited) return;
    this.child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl = this.buffer.indexOf("\n");
    while (nl >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.onLine(line);
      nl = this.buffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.method) {
      void this.answerServerRequest(msg.id, msg as ServerRequest);
    } else if (msg.id !== undefined) {
      const entry = this.pending.get(Number(msg.id));
      if (!entry) return;
      this.pending.delete(Number(msg.id));
      if (msg.error) {
        entry.reject(new AppServerError(msg.error.message ?? "erro do Codex", msg.error.code));
      } else {
        entry.resolve(msg.result);
      }
    } else if (msg.method) {
      this.opts.handlers.onNotification(msg as ServerNotification);
    }
  }

  private async answerServerRequest(id: number | string, req: ServerRequest): Promise<void> {
    try {
      this.write({ id, result: await this.opts.handlers.onServerRequest(req) });
    } catch (err) {
      const message = err instanceof Error ? err.message : "pedido não suportado";
      this.write({ id, error: { code: -32601, message } });
    }
  }
}
