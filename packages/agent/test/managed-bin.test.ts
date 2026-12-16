import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bundledCliVersion,
  isManagedCli,
  linkedVersion,
  MANAGED_CLIS,
  managedBin,
  resolveCliBin,
} from "../src/index.ts";

let dataDir = "";

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "botbot-managed-bin-"));
});
afterAll(async () => {
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

/** Cria `<dataDir>/bin/<cli>/<versão>/<cli>` (arquivo qualquer: nada é executado aqui). */
async function installFake(cli: "claude" | "codex", version: string) {
  const dir = join(dataDir, "bin", cli, version);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, cli), "#!/bin/sh\n");
}

async function pointCurrent(cli: "claude" | "codex", version: string) {
  const base = join(dataDir, "bin", cli);
  const tmp = join(base, `.link-${version}`);
  await symlink(version, tmp);
  await rename(tmp, join(base, "current"));
}

describe("binários gerenciados (P7-10)", () => {
  it("tabela fixa de pacotes; nomes fora dela não passam", () => {
    expect(MANAGED_CLIS.claude.pkg).toBe("@anthropic-ai/claude-code");
    expect(MANAGED_CLIS.codex.pkg).toBe("@openai/codex");
    expect(isManagedCli("claude")).toBe(true);
    expect(isManagedCli("codex")).toBe(true);
    for (const bad of ["chatgpt", "constructor", "__proto__", "toString", "", "../claude"]) {
      expect(isManagedCli(bad)).toBe(false);
    }
  });

  it("sem `current`: null, e o adaptador cai no binário fixado", () => {
    expect(managedBin(dataDir, "codex")).toBeNull();
    expect(resolveCliBin(undefined, dataDir, "codex")).toBeUndefined();
    expect(linkedVersion(dataDir, "codex", "current")).toBeNull();
  });

  it("com `current`: o adaptador usa o executável da versão ativa, pelo link", async () => {
    await installFake("codex", "1.0.0");
    await pointCurrent("codex", "1.0.0");
    const path = join(dataDir, "bin", "codex", "current", "codex");
    expect(managedBin(dataDir, "codex")).toBe(path);
    expect(resolveCliBin(undefined, dataDir, "codex")).toBe(path);
    expect(linkedVersion(dataDir, "codex", "current")).toBe("1.0.0");

    // A troca muda o alvo do link; o caminho que os processos novos usam continua o mesmo.
    await installFake("codex", "2.0.0");
    await pointCurrent("codex", "2.0.0");
    expect(resolveCliBin(undefined, dataDir, "codex")).toBe(path);
    expect(linkedVersion(dataDir, "codex", "current")).toBe("2.0.0");
  });

  it("CLAUDE_BIN/CODEX_BIN explícitos vencem o gerenciado", async () => {
    await installFake("claude", "3.0.0");
    await pointCurrent("claude", "3.0.0");
    expect(resolveCliBin("/tmp/claude-falso", dataDir, "claude")).toBe("/tmp/claude-falso");
    expect(resolveCliBin(undefined, dataDir, "claude")).toBe(
      join(dataDir, "bin", "claude", "current", "claude"),
    );
  });

  it("`current` apontando para uma versão apagada conta como ausente", async () => {
    await pointCurrent("codex", "9.9.9");
    expect(managedBin(dataDir, "codex")).toBeNull();
    expect(resolveCliBin(undefined, dataDir, "codex")).toBeUndefined();
  });

  it("versão fixada lida do package.json, sem rodar o CLI", () => {
    expect(bundledCliVersion("codex")).toMatch(/^\d+\.\d+\.\d+/);
    expect(bundledCliVersion("claude")).toMatch(/^\d+\.\d+\.\d+/);
  });
});
