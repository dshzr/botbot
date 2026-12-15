import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundledClaudeBin,
  bundledCodexBin,
  claudeCli,
  claudeProcessEnv,
  codexCli,
  codexProcessEnv,
  resolveCliBin,
  subscriptionDirs,
} from "@botbot/agent";
import type { SubscriptionKind as ProviderSubscriptionKind } from "@botbot/db";

/** Tipo na URL (`/api/subscriptions/:kind`). */
export const SUBSCRIPTION_PARAMS = ["claude", "chatgpt"] as const;
export type SubscriptionParam = (typeof SUBSCRIPTION_PARAMS)[number];

export const PROVIDER_KIND_OF: Record<SubscriptionParam, ProviderSubscriptionKind> = {
  claude: "claude_subscription",
  chatgpt: "chatgpt_subscription",
};
export const PARAM_OF: Record<ProviderSubscriptionKind, SubscriptionParam> = {
  claude_subscription: "claude",
  chatgpt_subscription: "chatgpt",
};

/** Relógio injetável (testes controlam o tempo limite do login e o cache do status). */
export type Clock = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export const LOGIN_TIMEOUT_MS = 10 * 60_000;
export const STATUS_TTL_MS = 60_000;
/** Tempo para o CLI imprimir o link antes de desistir. */
export const START_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 2_000;
/** Só o começo da saída é examinado à procura do link; o resto é descartado sem ser guardado. */
const MAX_SCAN_CHARS = 64 * 1024;

export type LoginState = "aguardando" | "conectado" | "erro" | "expirado";
export type LoginStart = {
  loginId: string;
  url: string;
  userCode: string | null;
  needsCode: boolean;
};
export type SubscriptionStatus = {
  status: "ok" | "nao_conectado" | "erro";
  account: string | null;
  cliVersion: string | null;
};

/** Status público da assinatura (`GET /api/subscriptions/:kind`). */
export type PublicSubscriptionStatus = "not_connected" | "connected" | "error";

/**
 * Regra única de status (lista de provedores e `GET /api/subscriptions/:kind`): vem do CLI
 * (`auth status`, em cache); logada, mas com o último uso marcado como erro no banco (R5) → `erro`.
 */
export function effectiveStatus(
  sub: SubscriptionStatus,
  rowStatus: string | null,
): SubscriptionStatus["status"] {
  return sub.status === "ok" && rowStatus === "error" ? "erro" : sub.status;
}

export const PUBLIC_STATUS_OF: Record<SubscriptionStatus["status"], PublicSubscriptionStatus> = {
  ok: "connected",
  nao_conectado: "not_connected",
  erro: "error",
};

/** Mensagens fixas: nada da saída do CLI chega ao cliente ou ao log. */
export const LOGIN_MESSAGES = {
  failed: "O login não foi concluído. Tente de novo.",
  expired: "O login expirou. Comece de novo.",
  replaced: "Outro login foi iniciado.",
  cancelled: "O login foi cancelado.",
} as const;

export class LoginStartError extends Error {
  override name = "LoginStartError";
}

/** Links aceitos de cada CLI (qualquer outra URL impressa é ignorada). */
const ALLOWED_HOSTS: Record<SubscriptionParam, string[]> = {
  claude: ["claude.ai", "claude.com", "anthropic.com"],
  chatgpt: ["openai.com", "chatgpt.com"],
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: remove as sequências ANSI do terminal.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
const URL_RE = /https:\/\/[^\s"'<>`]+/g;
const USER_CODE_RE = /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/;

const hostAllowed = (kind: SubscriptionParam, raw: string): boolean => {
  if (!URL.canParse(raw)) return false;
  const host = new URL(raw).hostname.toLowerCase();
  return ALLOWED_HOSTS[kind].some((h) => host === h || host.endsWith(`.${h}`));
};

/**
 * Procura o link (e, no ChatGPT, o código de dispositivo) na saída do CLI. Só o que casar com
 * estes formatos sai daqui; o resto da saída nunca é guardado nem repassado.
 */
export function parseLoginOutput(
  kind: SubscriptionParam,
  raw: string,
): { url: string; userCode: string | null } | null {
  const text = raw.replace(ANSI, "");
  let url: string | null = null;
  let urlEnd = 0;
  for (const m of text.matchAll(URL_RE)) {
    const candidate = m[0].replace(/[).,;:]+$/, "");
    if (hostAllowed(kind, candidate)) {
      url = candidate;
      urlEnd = (m.index ?? 0) + m[0].length;
      break;
    }
  }
  if (!url) return null;
  if (kind === "claude") return { url, userCode: null };
  const code = USER_CODE_RE.exec(text.slice(urlEnd));
  return code?.[1] ? { url, userCode: code[1] } : null;
}

type Entry = {
  id: string;
  workspaceId: string;
  kind: SubscriptionParam;
  child: ChildProcess;
  state: LoginState;
  error: string | null;
  timer: unknown;
  home: string;
  onDone: ((state: LoginState) => Promise<void> | void) | undefined;
};

export type SubscriptionManagerOptions = {
  /** `BOTBOT_DATA_DIR`. */
  dataDir: string;
  /** `CLAUDE_BIN`/`CODEX_BIN`: só para testes. Padrão: os binários dos pacotes fixados. */
  claudeBin?: string | undefined;
  codexBin?: string | undefined;
  clock?: Clock;
  /** Onde nascem os `HOME` vazios dos processos; padrão `os.tmpdir()`. */
  tmpRoot?: string;
  loginTimeoutMs?: number;
  statusTtlMs?: number;
  /** Prazo para o CLI imprimir o link (padrão 30 s), contado pelo `clock`. */
  startTimeoutMs?: number;
};

/** Mata o grupo do processo (o CLI pode ter filhos); SIGKILL se não sair a tempo. */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      // grupo já terminou
    }
  };
  signal("SIGTERM");
  if (child.exitCode === null && child.signalCode === null) {
    const force = setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
    force.unref();
    child.once("exit", () => clearTimeout(force));
  }
}

/** Roda um comando curto do CLI (logout) sem ler nem guardar a saída. */
function runQuiet(bin: string, args: string[], env: Record<string, string>): Promise<void> {
  return new Promise((resolve) => {
    execFile(bin, args, { env, timeout: 30_000, maxBuffer: 1024 * 1024 }, () => resolve());
  });
}

/**
 * Gerenciador do login das assinaturas e do status das contas.
 * - no máximo um login por workspace e tipo; o processo morre ao conectar, ao dar erro, quando
 *   começa outro login, no logout e depois de 10 minutos;
 * - status (`auth status`/`login status` + versão) em cache por 60 s.
 */
export function createSubscriptionManager(opts: SubscriptionManagerOptions) {
  const clock = opts.clock ?? systemClock;
  const tmpRoot = opts.tmpRoot ?? tmpdir();
  const loginTimeoutMs = opts.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
  const statusTtlMs = opts.statusTtlMs ?? STATUS_TTL_MS;
  const startTimeoutMs = opts.startTimeoutMs ?? START_TIMEOUT_MS;
  /**
   * Fila por workspace+tipo: um `start()` (ou `logout()`) só começa depois que o anterior terminou.
   * Sem ela, dois logins simultâneos passavam juntos pelo `await mkdtemp` e o primeiro processo
   * ficava fora do mapa, vivo e sem dono.
   */
  const queues = new Map<string, Promise<unknown>>();
  let closed = false;

  function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
    queues.set(key, run);
    void run
      .catch(() => {})
      .finally(() => {
        if (queues.get(key) === run) queues.delete(key);
      });
    return run;
  }
  const logins = new Map<string, Entry>();
  const statusCache = new Map<string, { at: number; value: Promise<SubscriptionStatus> }>();

  const keyOf = (workspaceId: string, kind: SubscriptionParam) => `${workspaceId}:${kind}`;
  // Explícito (testes) > versão ativa do painel > fixada; resolvido a cada uso (P7-12).
  const claudeBinNow = () => resolveCliBin(opts.claudeBin, opts.dataDir, "claude");
  const codexBinNow = () => resolveCliBin(opts.codexBin, opts.dataDir, "codex");
  const binOf = (kind: SubscriptionParam) =>
    kind === "claude"
      ? (claudeBinNow() ?? bundledClaudeBin())
      : (codexBinNow() ?? bundledCodexBin());
  const credDir = (workspaceId: string, kind: SubscriptionParam) => {
    const dirs = subscriptionDirs(opts.dataDir, workspaceId);
    return kind === "claude" ? dirs.claude : dirs.codex;
  };
  const envOf = (kind: SubscriptionParam, home: string, dir: string) =>
    kind === "claude"
      ? claudeProcessEnv(process.env, { home, claudeConfigDir: dir })
      : codexProcessEnv(process.env, { home, codexHome: dir });

  function invalidate(workspaceId: string, kind: SubscriptionParam): void {
    statusCache.delete(keyOf(workspaceId, kind));
  }

  /** Encerra o login (uma vez só): muda o estado, mata o processo e apaga o `HOME` temporário. */
  function finish(entry: Entry, state: LoginState, error: string | null): void {
    if (entry.state !== "aguardando") return;
    entry.state = state;
    entry.error = error;
    clock.clearTimeout(entry.timer);
    killTree(entry.child);
    void rm(entry.home, { recursive: true, force: true }).catch(() => {});
    invalidate(entry.workspaceId, entry.kind);
    const onDone = entry.onDone;
    if (onDone) {
      void Promise.resolve()
        .then(() => onDone(state))
        .catch(() => {});
    }
  }

  type StartHooks = { onDone?: (state: LoginState) => Promise<void> | void };

  function start(
    workspaceId: string,
    kind: SubscriptionParam,
    hooks: StartHooks = {},
  ): Promise<LoginStart> {
    return enqueue(keyOf(workspaceId, kind), () => startNow(workspaceId, kind, hooks));
  }

  async function startNow(
    workspaceId: string,
    kind: SubscriptionParam,
    hooks: StartHooks,
  ): Promise<LoginStart> {
    const key = keyOf(workspaceId, kind);
    if (closed) throw new LoginStartError("servidor encerrando");
    const previous = logins.get(key);
    if (previous) {
      finish(previous, "expirado", LOGIN_MESSAGES.replaced);
      logins.delete(key);
    }

    const dir = credDir(workspaceId, kind);
    const home = await mkdtemp(join(tmpRoot, "botbot-login-"));
    if (closed) {
      await rm(home, { recursive: true, force: true });
      throw new LoginStartError("servidor encerrando");
    }
    const args = kind === "claude" ? ["auth", "login", "--claudeai"] : ["login", "--device-auth"];
    let child: ChildProcess;
    try {
      child = spawn(binOf(kind), args, {
        env: envOf(kind, home, dir),
        cwd: home,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      await rm(home, { recursive: true, force: true });
      throw new LoginStartError("não foi possível iniciar o login");
    }
    child.stdin?.on("error", () => {});

    const entry: Entry = {
      id: randomUUID(),
      workspaceId,
      kind,
      child,
      state: "aguardando",
      error: null,
      timer: null,
      home,
      onDone: hooks.onDone,
    };
    // Defesa extra: nada pode ter entrado no mapa durante o `await`, mas, se entrou, morre aqui.
    const racing = logins.get(key);
    if (racing) finish(racing, "expirado", LOGIN_MESSAGES.replaced);
    logins.set(key, entry);
    entry.timer = clock.setTimeout(
      () => finish(entry, "expirado", LOGIN_MESSAGES.expired),
      loginTimeoutMs,
    );

    return new Promise<LoginStart>((resolve, reject) => {
      let scanned = "";
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        clock.clearTimeout(startTimer);
        finish(entry, "erro", LOGIN_MESSAGES.failed);
        if (logins.get(key) === entry) logins.delete(key);
        reject(new LoginStartError("o CLI não mostrou o link de login"));
      };
      const startTimer = clock.setTimeout(fail, startTimeoutMs);
      const onData = (chunk: Buffer) => {
        // Depois do link, a saída continua sendo drenada e é jogada fora.
        if (settled) return;
        scanned = (scanned + chunk.toString("utf8")).slice(0, MAX_SCAN_CHARS);
        const found = parseLoginOutput(kind, scanned);
        if (!found) return;
        settled = true;
        scanned = "";
        clock.clearTimeout(startTimer);
        resolve({
          loginId: entry.id,
          url: found.url,
          userCode: found.userCode,
          needsCode: kind === "claude",
        });
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.on("error", () => {
        fail();
        finish(entry, "erro", LOGIN_MESSAGES.failed);
      });
      child.on("exit", (code) => {
        if (!settled) return fail();
        finish(entry, code === 0 ? "conectado" : "erro", code === 0 ? null : LOGIN_MESSAGES.failed);
      });
    });
  }

  function find(workspaceId: string, kind: SubscriptionParam, loginId: string): Entry | null {
    const entry = logins.get(keyOf(workspaceId, kind));
    return entry && entry.id === loginId ? entry : null;
  }

  async function readStatus(workspaceId: string, kind: SubscriptionParam) {
    const dir = credDir(workspaceId, kind);
    const [auth, version] =
      kind === "claude"
        ? await (() => {
            const cli = claudeCli({ bin: claudeBinNow(), configDir: dir, tmpRoot });
            return Promise.allSettled([cli.authStatus(), cli.version()]);
          })()
        : await (() => {
            const cli = codexCli({ bin: codexBinNow(), codexHome: dir, tmpRoot });
            return Promise.allSettled([
              cli.loginStatus().then((s) => ({ loggedIn: s.loggedIn, account: null })),
              cli.version(),
            ]);
          })();
    const cliVersion = version.status === "fulfilled" ? version.value : null;
    if (auth.status === "rejected") {
      return { status: "erro", account: null, cliVersion } satisfies SubscriptionStatus;
    }
    return auth.value.loggedIn
      ? ({ status: "ok", account: auth.value.account, cliVersion } satisfies SubscriptionStatus)
      : ({ status: "nao_conectado", account: null, cliVersion } satisfies SubscriptionStatus);
  }

  async function logoutNow(workspaceId: string, kind: SubscriptionParam): Promise<void> {
    const key = keyOf(workspaceId, kind);
    const current = logins.get(key);
    if (current) {
      finish(current, "expirado", LOGIN_MESSAGES.cancelled);
      logins.delete(key);
    }
    const dir = credDir(workspaceId, kind);
    const home = await mkdtemp(join(tmpRoot, "botbot-logout-"));
    try {
      const args = kind === "claude" ? ["auth", "logout"] : ["logout"];
      await runQuiet(binOf(kind), args, envOf(kind, home, dir));
    } catch {
      // Sem binário: a pasta é apagada do mesmo jeito.
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
      invalidate(workspaceId, kind);
    }
  }

  return {
    start,
    /** Estado do login; de outro workspace, de outro tipo ou substituído → null. */
    get(workspaceId: string, kind: SubscriptionParam, loginId: string) {
      const entry = find(workspaceId, kind, loginId);
      return entry ? { state: entry.state, error: entry.error } : null;
    },
    /** Escreve o código colado pela pessoa no processo do login. */
    submitCode(
      workspaceId: string,
      kind: SubscriptionParam,
      loginId: string,
      code: string,
    ): "ok" | "not_found" | "closed" {
      const entry = find(workspaceId, kind, loginId);
      if (!entry) return "not_found";
      const stdin = entry.child.stdin;
      if (entry.state !== "aguardando" || !stdin || stdin.destroyed) return "closed";
      stdin.write(`${code}\n`);
      return "ok";
    },
    /** Status da conta pelo CLI oficial, em cache por 60 s. */
    status(workspaceId: string, kind: SubscriptionParam): Promise<SubscriptionStatus> {
      const key = keyOf(workspaceId, kind);
      const cached = statusCache.get(key);
      if (cached && clock.now() - cached.at < statusTtlMs) return cached.value;
      const value: Promise<SubscriptionStatus> = readStatus(workspaceId, kind).catch(() => ({
        status: "erro",
        account: null,
        cliVersion: null,
      }));
      statusCache.set(key, { at: clock.now(), value });
      return value;
    },
    invalidate,
    /**
     * Cancela o login em andamento: mata o processo e apaga o `HOME` temporário. Não toca nas
     * credenciais salvas. Desconhecido, já terminado, de outro tipo ou de outro workspace → false.
     */
    cancel(workspaceId: string, kind: SubscriptionParam, loginId: string): Promise<boolean> {
      const key = keyOf(workspaceId, kind);
      return enqueue(key, async () => {
        const entry = find(workspaceId, kind, loginId);
        if (entry?.state !== "aguardando") return false;
        finish(entry, "expirado", LOGIN_MESSAGES.cancelled);
        logins.delete(key);
        await rm(entry.home, { recursive: true, force: true }).catch(() => {});
        return true;
      });
    },
    /** Logout oficial, encerra o login em andamento e apaga a pasta de credenciais do tipo. */
    logout(workspaceId: string, kind: SubscriptionParam): Promise<void> {
      // Na mesma fila do start(): um login que estava nascendo é encerrado aqui, não depois.
      return enqueue(keyOf(workspaceId, kind), () => logoutNow(workspaceId, kind));
    },
    /** Mata todos os logins em andamento e recusa novos (fechamento do servidor). */
    async shutdown(): Promise<void> {
      // Starts na fila ou no `await mkdtemp` veem `closed` e desistem; os que já estão no mapa morrem aqui.
      closed = true;
      for (const [key, entry] of logins) {
        finish(entry, "expirado", LOGIN_MESSAGES.cancelled);
        logins.delete(key);
      }
    },
  };
}

export type SubscriptionManager = ReturnType<typeof createSubscriptionManager>;
