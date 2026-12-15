/**
 * Configuração pela própria tag:
 * `<script src="https://<api>/widget.js" data-botbot-inbox="<publicKey>" async></script>`.
 * A API é a origem do `src` (ou `data-botbot-api`, se vier).
 */
export function scriptConfig(): { apiBase: string; publicKey: string } | null {
  const current = document.currentScript;
  const script =
    current instanceof HTMLScriptElement && current.dataset.botbotInbox
      ? current
      : document.querySelector<HTMLScriptElement>("script[data-botbot-inbox]");
  const publicKey = script?.dataset.botbotInbox;
  if (!script || !publicKey) return null;
  try {
    const apiBase = script.dataset.botbotApi ?? new URL(script.src, document.baseURI).origin;
    return { apiBase, publicKey };
  } catch {
    return null;
  }
}

/** Roda quando o `<body>` existir (script no `<head>` sem `defer`). */
export function whenBody(run: () => void): void {
  if (document.body) run();
  else document.addEventListener("DOMContentLoaded", run, { once: true });
}
