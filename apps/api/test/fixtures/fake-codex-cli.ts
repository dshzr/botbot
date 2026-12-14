/**
 * `codex` falso para os testes da API (rodado por um lançador `sh` com `node`).
 * - `--version` → versão fixa.
 * - `login status` → 0 com o marcador em `CODEX_HOME`, senão 1 com "Not logged in".
 * - `login --device-auth` → imprime ruído (com texto parecido com token), o link e o código de
 *   dispositivo; espera o arquivo `FAKE_DIR/codex-approve` (a pessoa aprovou no navegador),
 *   grava o marcador e sai com 0.
 * - `logout` → apaga o marcador e registra a chamada em `FAKE_DIR`.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const codexHome = process.env.CODEX_HOME ?? "";
const fakeDir = process.env.FAKE_DIR ?? "";
const marker = join(codexHome, "fake-logged-in");

const DEVICE_URL = "https://auth.openai.com/codex/device";
const USER_CODE = "ABCD-EFGH";
const LEAK = "eyJhbGciOiJSUzI1NiJ9.VAZAMENTOcodex.assinatura0123456789";

const out = (s: string) => process.stdout.write(s);

if (args[0] === "--version") {
  out("codex-cli 0.177.4\n");
  process.exit(0);
}

if (args[0] === "login" && args[1] === "status") {
  if (existsSync(marker)) {
    out("Logged in using ChatGPT\n");
    process.exit(0);
  }
  process.stderr.write("Not logged in\n");
  process.exit(1);
}

if (args[0] === "logout") {
  rmSync(marker, { force: true });
  writeFileSync(join(fakeDir, "codex-logout.called"), "1");
  out("Successfully logged out\n");
  process.exit(0);
}

if (args[0] === "login" && args.includes("--device-auth")) {
  writeFileSync(join(fakeDir, "codex-login.pid"), String(process.pid));
  out(`id_token=${LEAK}\n`);
  out(
    "Welcome to Codex\n\nFollow these steps to sign in with ChatGPT using device code authorization:\n\n",
  );
  out(
    `1. Open this link in your browser and sign in to your account\n   \u001b[94m${DEVICE_URL}\u001b[0m\n\n`,
  );
  out(
    `2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94m${USER_CODE}\u001b[0m\n\n`,
  );
  const approve = join(fakeDir, "codex-approve");
  const timer = setInterval(() => {
    if (!existsSync(approve)) return;
    clearInterval(timer);
    writeFileSync(marker, "1");
    out(`Successfully logged in. refresh_token=${LEAK}\n`);
    process.exit(0);
  }, 25);
} else if (args[0] !== "login") {
  process.stderr.write(`fake-codex: comando desconhecido ${args.join(" ")}\n`);
  process.exit(2);
}
