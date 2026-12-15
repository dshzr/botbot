// Gera `dist/widget.js` e `dist/page.js` (IIFE, sem dependências, minificados) com o esbuild.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, context } from "esbuild";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const ENTRIES = { "widget.js": "src/widget.ts", "page.js": "src/page.ts" };
const OPTIONS = {
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2020"],
  platform: "browser",
  legalComments: "none",
};

/** Monta os dois scripts; `write: false` devolve o código sem gravar (teste de tamanho). */
export async function buildScripts({ write = true } = {}) {
  const out = {};
  for (const [name, entry] of Object.entries(ENTRIES)) {
    const result = await build({
      ...OPTIONS,
      entryPoints: [here(entry)],
      write: false,
    });
    out[name] = result.outputFiles[0].text;
  }
  if (write) {
    await mkdir(here("dist/"), { recursive: true });
    for (const [name, code] of Object.entries(out)) await writeFile(here(`dist/${name}`), code);
  }
  return out;
}

/** `--watch` (o `pnpm dev`): regrava `dist/` a cada mudança em `src/`. */
async function watch() {
  for (const [name, entry] of Object.entries(ENTRIES)) {
    const ctx = await context({
      ...OPTIONS,
      entryPoints: [here(entry)],
      outfile: here(`dist/${name}`),
    });
    await ctx.watch();
  }
  console.log("widget: observando src/");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--watch")) {
    await watch();
  } else {
    const out = await buildScripts();
    for (const [name, code] of Object.entries(out)) console.log(`${name}: ${code.length} bytes`);
  }
}
