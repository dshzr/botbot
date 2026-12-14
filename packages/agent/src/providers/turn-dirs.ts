import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

/** Pasta de trabalho e `HOME` novos, dentro de `tmpRoot`; `dispose` apaga os dois. */
export async function makeTurnDirs(tmpRoot: string, prefix: string) {
  await mkdir(tmpRoot, { recursive: true });
  const base = await mkdtemp(join(tmpRoot, prefix));
  const cwd = join(base, "work");
  const home = join(base, "home");
  await mkdir(cwd);
  await mkdir(home);
  return { cwd, home, dispose: () => rm(base, { recursive: true, force: true }) };
}
