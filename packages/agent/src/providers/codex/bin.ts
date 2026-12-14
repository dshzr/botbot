import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const TARGETS: Record<string, { pkg: string; triple: string }> = {
  "darwin-arm64": { pkg: "@openai/codex-darwin-arm64", triple: "aarch64-apple-darwin" },
  "darwin-x64": { pkg: "@openai/codex-darwin-x64", triple: "x86_64-apple-darwin" },
  "linux-arm64": { pkg: "@openai/codex-linux-arm64", triple: "aarch64-unknown-linux-musl" },
  "linux-x64": { pkg: "@openai/codex-linux-x64", triple: "x86_64-unknown-linux-musl" },
  "win32-arm64": { pkg: "@openai/codex-win32-arm64", triple: "aarch64-pc-windows-msvc" },
  "win32-x64": { pkg: "@openai/codex-win32-x64", triple: "x86_64-pc-windows-msvc" },
};

/**
 * `codex` nativo que acompanha o `@openai/codex` fixado. O pacote principal é só um lançador Node
 * (`bin/codex.js`); o executável fica em um pacote opcional por plataforma
 * (`@openai/codex-<so>-<arch>/vendor/<triple>/bin/codex`), resolvido a partir do pacote principal.
 */
export function bundledCodexBin(): string {
  const target = TARGETS[`${process.platform}-${process.arch}`];
  if (!target) throw new Error("plataforma sem executável do Codex");
  const codexRequire = createRequire(
    createRequire(import.meta.url).resolve("@openai/codex/package.json"),
  );
  const exe = process.platform === "win32" ? "codex.exe" : "codex";
  const pkgJson = codexRequire.resolve(`${target.pkg}/package.json`);
  const path = join(dirname(pkgJson), "vendor", target.triple, "bin", exe);
  if (!existsSync(path)) throw new Error("executável do Codex não encontrado");
  return path;
}
