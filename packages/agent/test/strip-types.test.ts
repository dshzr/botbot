import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));

// A API e o worker rodam o `.ts` direto no Node (só remoção de tipos). O Vitest transpila e não
// pega sintaxe que o Node recusa (parameter property, enum, namespace): este teste carrega o pacote
// num Node puro.
describe("carrega no Node sem transpilar", () => {
  it("import de src/index.ts num processo node", async () => {
    const { stdout } = await run(
      process.execPath,
      ["--input-type=module", "-e", `await import(${JSON.stringify(entry)}); console.log("ok");`],
      { env: { PATH: process.env.PATH ?? "" }, timeout: 20_000 },
    );
    expect(stdout.trim()).toBe("ok");
  });
});
