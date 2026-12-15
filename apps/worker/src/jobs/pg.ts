import { spawn } from "node:child_process";

/**
 * Variáveis PG* (libpq) a partir de uma `DATABASE_URL`. A senha vai para o processo filho só por
 * `PGPASSWORD`, nunca pela linha de comando (que qualquer um vê no `ps`).
 */
export function pgEnv(databaseUrl: string): Record<string, string> {
  const u = new URL(databaseUrl);
  const env: Record<string, string> = {
    PGHOST: decodeURIComponent(u.hostname),
    PGPORT: u.port || "5432",
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  const ssl = u.searchParams.get("sslmode");
  if (ssl) env.PGSSLMODE = ssl;
  return env;
}

/**
 * Ambiente mínimo do filho: o necessário para achar o binário e falar português, mais as PG*.
 * Nada do resto do worker (S3, chave mestra, DATABASE_URL) passa adiante.
 */
function childEnv(databaseUrl: string): NodeJS.ProcessEnv {
  const keep = ["PATH", "HOME", "LANG", "LC_ALL", "TZ", "TMPDIR"];
  const base = Object.fromEntries(
    keep.flatMap((k) => (process.env[k] ? [[k, process.env[k] as string]] : [])),
  );
  return { ...base, ...pgEnv(databaseUrl) };
}

/** Troca por `***` qualquer pedaço da URL que seja segredo (senha, crua ou codificada). */
export function redact(text: string, databaseUrl: string): string {
  let out = text;
  try {
    const u = new URL(databaseUrl);
    for (const secret of [u.password, decodeURIComponent(u.password)]) {
      if (secret) out = out.split(secret).join("***");
    }
  } catch {
    // URL inválida: nada a esconder dela
  }
  return out;
}

export class PgToolError extends Error {
  override name = "PgToolError";
}

/**
 * Roda `pg_dump`/`pg_restore` com as credenciais por env. Falha → `PgToolError` com o código de
 * saída e o fim do stderr, já sem a senha.
 */
export function runPgTool(
  bin: string,
  args: string[],
  databaseUrl: string,
  label: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      env: childEnv(databaseUrl),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      reject(
        new PgToolError(
          err.code === "ENOENT"
            ? `${label} não encontrado (instale o cliente do Postgres ou ajuste o caminho do binário)`
            : `${label} não pôde ser iniciado (${err.code ?? err.name})`,
        ),
      );
    });
    child.on("close", (code, signal) => {
      if (code === 0) return resolve();
      const tail = redact(stderr.trim().split("\n").slice(-5).join(" | "), databaseUrl);
      reject(
        new PgToolError(
          `${label} falhou (${signal ? `sinal ${signal}` : `saída ${code}`})${tail ? `: ${tail}` : ""}`,
        ),
      );
    });
  });
}
