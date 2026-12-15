import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import {
  bundledCliVersion,
  linkedVersion,
  MANAGED_CLIS,
  type ManagedCli,
  managedCliDir,
} from "@botbot/agent";
import { z } from "zod";
import { inspectNpmTarball } from "./tar-inspect.ts";

/** Versão estrita (semver 2.0): vira nome de pasta e vai ao `--version` só para comparar. */
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export type CliUpdateErrorCode =
  | "atualizacao_em_andamento"
  | "registro_indisponivel"
  | "download_falhou"
  | "integridade_invalida"
  | "instalacao_falhou"
  | "versao_nao_responde"
  | "sem_versao_anterior";

const STATUS_OF: Record<CliUpdateErrorCode, number> = {
  atualizacao_em_andamento: 409,
  sem_versao_anterior: 409,
  registro_indisponivel: 502,
  download_falhou: 502,
  integridade_invalida: 422,
  instalacao_falhou: 422,
  versao_nao_responde: 422,
};

const MESSAGE_OF: Record<CliUpdateErrorCode, string> = {
  atualizacao_em_andamento: "Já existe uma atualização deste CLI em andamento.",
  registro_indisponivel: "Não foi possível consultar a versão nova no registro do npm.",
  download_falhou: "Não foi possível baixar a versão nova.",
  integridade_invalida: "O pacote baixado não confere com o registro. Nada foi trocado.",
  instalacao_falhou: "Não foi possível instalar a versão nova. A versão atual continua ativa.",
  versao_nao_responde: "A versão nova não respondeu como esperado. A versão atual continua ativa.",
  sem_versao_anterior: "Não há versão anterior para voltar.",
};

/** Erro com código fixo: a mensagem é sempre a da tabela (nada de saída de comando ou do registro). */
export class CliUpdateError extends Error {
  readonly code: CliUpdateErrorCode;
  readonly status: number;
  constructor(code: CliUpdateErrorCode) {
    super(MESSAGE_OF[code]);
    this.name = "CliUpdateError";
    this.code = code;
    this.status = STATUS_OF[code];
  }
}

export type CliVersions = {
  /** Versão ativa: a do link `current` ou, sem ele, a fixada no `package.json`. */
  installed: string | null;
  /** Última no registro (cache de 1 h); `null` se o registro falhar. */
  latest: string | null;
  /** Versão guardada para voltar (`previous`), ou `null`. */
  previous: string | null;
};

export type CliUpdater = {
  versions(): Promise<Record<ManagedCli, CliVersions>>;
  update(cli: ManagedCli): Promise<{ installed: string; changed: boolean }>;
  rollback(cli: ManagedCli): Promise<{ installed: string }>;
};

export type CliUpdaterOptions = {
  /** `BOTBOT_DATA_DIR`: as versões ficam em `<dataDir>/bin/<cli>/<versão>`. */
  dataDir: string;
  /** `NPM_REGISTRY_URL` (padrão do env: https://registry.npmjs.org). */
  registryUrl: string;
  /** Executável do npm (`NPM_BIN`, padrão `npm` do PATH). */
  npmBin?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Teto do tarball (padrão 200 MB). */
  maxTarballBytes?: number;
  /** Prazo do download (padrão 5 min). */
  downloadTimeoutMs?: number;
  /** Prazo da consulta ao registro (padrão 10 s). */
  registryTimeoutMs?: number;
  /** Prazo do `npm install` (padrão 5 min). */
  installTimeoutMs?: number;
  /** Prazo do `--version` (padrão 15 s). */
  versionTimeoutMs?: number;
  /** Validade do `latest` em cache (padrão 1 h). */
  latestTtlMs?: number;
};

const MAX_METADATA_BYTES = 1024 * 1024;

const Metadata = z.object({
  name: z.string(),
  version: z.string().regex(SEMVER),
  dist: z.object({ tarball: z.string(), integrity: z.string() }),
});
type Metadata = z.infer<typeof Metadata>;

/** Executáveis nativos (pacotes opcionais por plataforma de cada CLI), relativos a `node_modules`. */
const NATIVE: Record<ManagedCli, (plat: string, arch: string) => string[]> = {
  // `@anthropic-ai/claude-code-<so>-<arch>[-musl]/claude`: o `bin/claude.exe` do pacote principal
  // é um marcador que o postinstall troca, e o postinstall não roda (--ignore-scripts).
  claude: (plat, arch) => {
    const base = `@anthropic-ai/claude-code-${plat}-${arch}`;
    const exe = plat === "win32" ? "claude.exe" : "claude";
    const names = plat === "linux" ? [base, `${base}-musl`] : [base];
    return names.map((n) => join(n, exe));
  },
  // `@openai/codex-<so>-<arch>/vendor/<triple>/bin/codex` (o `bin/codex.js` é um lançador Node).
  codex: (plat, arch) => {
    const triple: Record<string, string> = {
      "darwin-arm64": "aarch64-apple-darwin",
      "darwin-x64": "x86_64-apple-darwin",
      "linux-arm64": "aarch64-unknown-linux-musl",
      "linux-x64": "x86_64-unknown-linux-musl",
      "win32-arm64": "aarch64-pc-windows-msvc",
      "win32-x64": "x86_64-pc-windows-msvc",
    };
    const t = triple[`${plat}-${arch}`];
    if (!t) return [];
    const exe = plat === "win32" ? "codex.exe" : "codex";
    return [join(`@openai/codex-${plat}-${arch}`, "vendor", t, "bin", exe)];
  },
};

type ExecResult = { ok: boolean; stdout: string };

/** `execFile` com argumentos fixos (sem shell); nunca lança. */
function run(
  bin: string,
  args: string[],
  opts: { cwd?: string; env: Record<string, string>; timeoutMs: number },
): Promise<ExecResult> {
  return new Promise((done) => {
    execFile(
      bin,
      args,
      {
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        env: opts.env,
        timeout: opts.timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout) => done({ ok: !err, stdout: typeof stdout === "string" ? stdout : "" }),
    );
  });
}

/** Lê o corpo com teto de bytes (o registro não manda metadados enormes). */
async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > max) throw new Error("metadados grandes demais");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Digests sha512 (base64) de um campo `integrity` (SRI, pode ter várias entradas). */
function sha512Digests(integrity: string): string[] {
  return integrity
    .trim()
    .split(/\s+/)
    .filter((e) => e.startsWith("sha512-"))
    .map((e) => e.slice("sha512-".length).split("?")[0] ?? "");
}

/**
 * Varre tudo o que o `npm install` escreveu em `root` e recusa (`instalacao_falhou`) o que poderia
 * ler, escrever ou executar fora dele: symlink cujo caminho real sai de `root` (ou está quebrado),
 * arquivo comum com mais de um nome (hardlink), bit setuid/setgid e qualquer tipo especial
 * (FIFO, socket, dispositivo). Links internos, como os de `node_modules/.bin`, passam.
 */
export async function scanInstalledTree(root: string): Promise<void> {
  const fail = () => new CliUpdateError("instalacao_falhou");
  const top = await realpath(root).catch(() => null);
  if (!top) throw fail();
  const inside = (p: string) => p === top || p.startsWith(top + sep);
  const walk = async (dir: string): Promise<void> => {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      throw fail();
    }
    for (const name of names) {
      const p = join(dir, name);
      const st = await lstat(p).catch(() => null);
      if (!st) throw fail();
      if (st.isSymbolicLink()) {
        const real = await realpath(p).catch(() => null);
        if (!real || !inside(real)) throw fail();
        continue;
      }
      if (st.mode & 0o6000) throw fail();
      if (st.isDirectory()) await walk(p);
      else if (!st.isFile() || st.nlink !== 1) throw fail();
    }
  };
  await walk(top);
}

/** `true` se a saída do `--version` tem a versão como palavra (ex.: `codex-cli 1.2.3`). */
export function versionMatches(output: string, version: string): boolean {
  return output.split(/[\s(),]+/).some((tok) => tok === version || tok === `v${version}`);
}

/**
 * Atualização dos CLIs das assinaturas pelo painel (P7-10/P7-11). Cada versão fica em
 * `<dataDir>/bin/<cli>/<versão>/` (`pkg/` com o pacote e `<cli>`, link para o executável);
 * `current` aponta para a ativa e `previous` para a anterior. A troca é atômica (link temporário +
 * `rename`) e só acontece depois que o `--version` da nova responde a versão esperada.
 */
export function createCliUpdater(opts: CliUpdaterOptions): CliUpdater {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const registry = new URL(
    opts.registryUrl.endsWith("/") ? opts.registryUrl : `${opts.registryUrl}/`,
  );
  const npmBin = opts.npmBin ?? "npm";
  const maxBytes = opts.maxTarballBytes ?? 200 * 1024 * 1024;
  const downloadTimeoutMs = opts.downloadTimeoutMs ?? 5 * 60_000;
  const registryTimeoutMs = opts.registryTimeoutMs ?? 10_000;
  const installTimeoutMs = opts.installTimeoutMs ?? 5 * 60_000;
  const versionTimeoutMs = opts.versionTimeoutMs ?? 15_000;
  const ttl = opts.latestTtlMs ?? 60 * 60_000;

  /** Uma operação por CLI de cada vez neste processo (atualizar ou voltar). */
  const busy = new Set<ManagedCli>();
  const latestCache = new Map<ManagedCli, { at: number; version: string }>();

  async function metadata(cli: ManagedCli): Promise<Metadata> {
    const { pkg } = MANAGED_CLIS[cli];
    const url = new URL(`${pkg}/latest`, registry);
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(registryTimeoutMs),
      });
    } catch {
      throw new CliUpdateError("registro_indisponivel");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new CliUpdateError("registro_indisponivel");
    }
    let parsed: Metadata;
    try {
      parsed = Metadata.parse(JSON.parse(await readCapped(res, MAX_METADATA_BYTES)));
    } catch {
      throw new CliUpdateError("registro_indisponivel");
    }
    if (parsed.name !== pkg) throw new CliUpdateError("registro_indisponivel");
    latestCache.set(cli, { at: now(), version: parsed.version });
    return parsed;
  }

  async function latest(cli: ManagedCli): Promise<string | null> {
    const hit = latestCache.get(cli);
    if (hit && now() - hit.at < ttl) return hit.version;
    try {
      return (await metadata(cli)).version;
    } catch {
      return null; // registro fora: `latest` nulo e nada em cache
    }
  }

  /** Baixa o tarball para `dest`, calculando o sha512 no caminho; teto de tamanho e de tempo. */
  async function download(meta: Metadata, dest: string): Promise<string> {
    let url: URL;
    try {
      url = new URL(meta.dist.tarball);
    } catch {
      throw new CliUpdateError("registro_indisponivel");
    }
    // Só da mesma origem do registro configurado (nada de URL arbitrária vinda dos metadados).
    if (url.origin !== registry.origin) throw new CliUpdateError("registro_indisponivel");
    const signal = AbortSignal.timeout(downloadTimeoutMs);
    let res: Response;
    try {
      res = await doFetch(url, { redirect: "error", signal });
    } catch {
      throw new CliUpdateError("download_falhou");
    }
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (!res.ok || !res.body || declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new CliUpdateError("download_falhou");
    }
    const hash = createHash("sha512");
    let size = 0;
    const body = Readable.fromWeb(res.body as WebReadableStream<Uint8Array>);
    try {
      await pipeline(
        body,
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            size += chunk.byteLength;
            if (size > maxBytes) throw new Error("tarball grande demais");
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(dest, { mode: 0o600 }),
      );
    } catch {
      throw new CliUpdateError("download_falhou");
    }
    return hash.digest("base64");
  }

  /**
   * Executável seguro antes de qualquer `chmod` ou execução: não é symlink, o caminho real fica
   * dentro do pacote (pega também pasta-pai que é link, como um `file:` do npm apontando para fora)
   * e é um arquivo comum com um só nome (hardlink para fora não passa). Devolve o caminho real.
   */
  async function safeExecutable(p: string, root: string): Promise<string> {
    const own = await lstat(p).catch(() => null);
    if (!own || own.isSymbolicLink()) throw new CliUpdateError("instalacao_falhou");
    const real = await realpath(p).catch(() => null);
    if (!real?.startsWith(root + sep)) throw new CliUpdateError("instalacao_falhou");
    const st = await lstat(real).catch(() => null);
    if (!st?.isFile() || st.nlink !== 1) throw new CliUpdateError("instalacao_falhou");
    return real;
  }

  /**
   * Caminho real do executável: o nativo da plataforma (içado para `<prefixo>/node_modules` ou,
   * em conflito, aninhado no pacote), senão o `bin` do pacote. Candidato que existe mas não é
   * seguro recusa a instalação (não cai para o próximo).
   */
  async function findExecutable(cli: ManagedCli, prefix: string, pkgDir: string): Promise<string> {
    const root = await realpath(prefix);
    for (const rel of NATIVE[cli](process.platform, process.arch)) {
      for (const base of [prefix, pkgDir]) {
        const p = join(base, "node_modules", rel);
        // `lstat` em vez de `existsSync`: um link quebrado também conta como presente (e é recusado).
        if (await lstat(p).catch(() => null)) return safeExecutable(p, root);
      }
    }
    let bin: unknown;
    try {
      const pkg = JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8"));
      bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[MANAGED_CLIS[cli].bin];
    } catch {
      throw new CliUpdateError("instalacao_falhou");
    }
    if (typeof bin !== "string") throw new CliUpdateError("instalacao_falhou");
    return safeExecutable(resolve(pkgDir, bin), root);
  }

  /** Link atômico: cria `.link-…` e renomeia por cima de `current`/`previous`. */
  async function swapLink(dir: string, name: "current" | "previous", target: string) {
    const tmp = join(dir, `.link-${randomUUID()}`);
    await symlink(target, tmp);
    try {
      await rename(tmp, join(dir, name));
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  /** Ambiente mínimo: só o PATH (o npm precisa achar o `node`) e pastas descartáveis. */
  async function minimalEnv(work: string): Promise<Record<string, string>> {
    const home = join(work, "home");
    await mkdir(home, { recursive: true });
    // Configurações vazias: nada de `.npmrc` (com tokens) do usuário ou do sistema.
    const userrc = join(work, "npmrc-usuario");
    const globalrc = join(work, "npmrc-global");
    await writeFile(userrc, "", { mode: 0o600 });
    await writeFile(globalrc, "", { mode: 0o600 });
    return {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: home,
      TMPDIR: home,
      npm_config_cache: join(work, "cache"),
      npm_config_userconfig: userrc,
      npm_config_globalconfig: globalrc,
      npm_config_update_notifier: "false",
      npm_config_fund: "false",
      npm_config_audit: "false",
    };
  }

  async function withLock<T>(cli: ManagedCli, fn: () => Promise<T>): Promise<T> {
    if (busy.has(cli)) throw new CliUpdateError("atualizacao_em_andamento");
    busy.add(cli);
    try {
      return await fn();
    } finally {
      busy.delete(cli);
    }
  }

  /** Apaga versões que não são nem `current` nem `previous`. */
  async function prune(dir: string, cli: ManagedCli) {
    const keep = new Set(
      [
        linkedVersion(opts.dataDir, cli, "current"),
        linkedVersion(opts.dataDir, cli, "previous"),
      ].filter((v): v is string => v !== null),
    );
    for (const name of await readdir(dir)) {
      if (SEMVER.test(name) && !keep.has(name)) {
        await rm(join(dir, name), { recursive: true, force: true });
      }
    }
  }

  async function update(cli: ManagedCli) {
    return withLock(cli, async () => {
      const dir = managedCliDir(opts.dataDir, cli);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      // Sobras de uma atualização interrompida (o processo caiu no meio).
      for (const name of await readdir(dir)) {
        if (name.startsWith(".tmp-") || name.startsWith(".link-")) {
          await rm(join(dir, name), { recursive: true, force: true });
        }
      }
      const meta = await metadata(cli);
      const version = meta.version;
      const current = linkedVersion(opts.dataDir, cli, "current");
      if (current === version && existsSync(join(dir, version))) {
        return { installed: version, changed: false };
      }

      const work = await mkdtemp(join(dir, ".tmp-"));
      try {
        const tgz = join(work, "pacote.tgz");
        const digest = await download(meta, tgz);
        // Integridade ANTES de abrir o pacote; sem sha512 no registro também recusa.
        if (!sha512Digests(meta.dist.integrity).includes(digest)) {
          throw new CliUpdateError("integridade_invalida");
        }

        const env = await minimalEnv(work);
        // Recusa antecipada: `..`, caminho absoluto, link, pax esquisito etc. recusam tudo antes
        // de qualquer coisa ser escrita. Quem extrai é o próprio npm (node-tar, que descarta links).
        await inspectNpmTarball(tgz).catch(() => {
          throw new CliUpdateError("instalacao_falhou");
        });
        // Monta `<work>/v/{pkg,<cli>}` e move para `<dir>/<versão>` de uma vez. `pkg` é um
        // prefixo do npm só para este pacote: o .tgz conferido entra como arquivo local.
        const staged = join(work, "v");
        const prefix = join(staged, "pkg");
        await mkdir(prefix, { recursive: true });
        await writeFile(
          join(prefix, "package.json"),
          `${JSON.stringify({ name: "botbot-cli", version: "0.0.0", private: true })}\n`,
        );
        const install = await run(
          npmBin,
          [
            "install",
            tgz,
            "--no-save",
            "--omit=dev",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--no-package-lock",
            "--workspaces=false",
            `--registry=${registry.href}`,
            `--prefix=${prefix}`,
          ],
          { cwd: prefix, env, timeoutMs: installTimeoutMs },
        );
        if (!install.ok) throw new CliUpdateError("instalacao_falhou");
        // O pacote instalado é mesmo o que foi pedido (pasta de verdade, nome e versão certos).
        const pkgDir = join(prefix, "node_modules", MANAGED_CLIS[cli].pkg);
        const pkgStat = await lstat(pkgDir).catch(() => null);
        if (!pkgStat?.isDirectory()) throw new CliUpdateError("instalacao_falhou");
        let installed: { name?: unknown; version?: unknown };
        try {
          installed = JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8"));
        } catch {
          throw new CliUpdateError("instalacao_falhou");
        }
        if (installed.name !== MANAGED_CLIS[cli].pkg || installed.version !== version) {
          throw new CliUpdateError("instalacao_falhou");
        }
        // Segunda barreira, sobre o que o npm de fato escreveu (pacote e dependências).
        await scanInstalledTree(prefix);

        // Caminho real já conferido (dentro do prefixo, sem link): só ele recebe chmod e executa.
        const exe = await findExecutable(cli, prefix, pkgDir);
        await chmod(exe, 0o755);
        const rel = relative(await realpath(staged), exe);
        if (isAbsolute(rel) || rel.startsWith("..")) throw new CliUpdateError("instalacao_falhou");
        await symlink(rel, join(staged, MANAGED_CLIS[cli].bin));
        // Uma pasta com o mesmo nome (ex.: a `previous`, numa volta de versão no registro) sai
        // para o lado e só é apagada se a nova responder.
        const target = join(dir, version);
        const aside = join(work, "substituida");
        const hadOld = existsSync(target);
        if (hadOld) await rename(target, aside);
        await rename(staged, target);

        // Só troca depois que a nova responde a própria versão.
        const check = await run(join(target, MANAGED_CLIS[cli].bin), ["--version"], {
          env,
          timeoutMs: versionTimeoutMs,
        });
        if (!check.ok || !versionMatches(check.stdout, version)) {
          await rm(target, { recursive: true, force: true });
          if (hadOld) await rename(aside, target);
          throw new CliUpdateError("versao_nao_responde");
        }

        if (current && current !== version) await swapLink(dir, "previous", current);
        await swapLink(dir, "current", version);
        await prune(dir, cli);
        return { installed: version, changed: true };
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    });
  }

  async function rollback(cli: ManagedCli) {
    return withLock(cli, async () => {
      const dir = managedCliDir(opts.dataDir, cli);
      const prev = linkedVersion(opts.dataDir, cli, "previous");
      if (!prev || !SEMVER.test(prev) || !existsSync(join(dir, prev, MANAGED_CLIS[cli].bin))) {
        throw new CliUpdateError("sem_versao_anterior");
      }
      const current = linkedVersion(opts.dataDir, cli, "current");
      await swapLink(dir, "current", prev);
      if (current && current !== prev) await swapLink(dir, "previous", current);
      return { installed: prev };
    });
  }

  async function versionsOf(cli: ManagedCli): Promise<CliVersions> {
    return {
      installed: linkedVersion(opts.dataDir, cli, "current") ?? bundledCliVersion(cli),
      latest: await latest(cli),
      previous: linkedVersion(opts.dataDir, cli, "previous"),
    };
  }

  return {
    async versions() {
      const [claude, codex] = await Promise.all([versionsOf("claude"), versionsOf("codex")]);
      return { claude, codex };
    },
    update,
    rollback,
  };
}
