import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ENTRYPOINTS = [
  "apps/api/src/index.ts",
  "apps/worker/src/index.ts",
  "apps/whatsapp/src/index.ts",
];
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** Roda o arquivo num Node puro, sem ambiente: devolve código de saída e stderr. */
function runNode(file: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [file],
      { cwd: tmpdir(), env: { PATH: process.env.PATH ?? "" }, timeout: 30_000 },
      (err, _stdout, stderr) => {
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stderr });
      },
    );
  });
}

// API, worker e serviço whatsapp rodam o `.ts` direto no Node (só remoção de tipos). O Vitest
// transpila e não pega sintaxe que o Node recusa (parameter property, enum, namespace): aqui cada
// entrada sobe num Node puro. Sem variáveis de ambiente ela para no `loadEnv`, depois de carregar
// todos os módulos; falha de sintaxe aparece antes disso.
describe("entradas carregam no Node sem transpilar", () => {
  it.each(ENTRYPOINTS)(
    "%s chega ao loadEnv",
    async (entry) => {
      const { code, stderr } = await runNode(`${root}${entry}`);
      expect(stderr).not.toContain("ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX");
      expect(stderr).not.toContain("SyntaxError");
      expect(stderr).toContain("Ambiente inválido");
      expect(code).not.toBe(0);
    },
    40_000,
  );
});
