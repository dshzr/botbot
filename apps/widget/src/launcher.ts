import { type ChatDeps, mountChat } from "./chat.ts";
import { el, safeColor } from "./dom.ts";
import { CHAT_CSS } from "./styles.ts";

export type Mounted = { element: HTMLElement; ready: Promise<void>; destroy(): void };

type MountOptions = {
  apiBase: string;
  publicKey: string;
  /** Onde pendurar (padrão: `document.body`). */
  target?: HTMLElement;
  deps?: Partial<ChatDeps>;
};

/** Host com shadow root: o CSS do site não mexe no chat e o do chat não vaza. */
function shadowHost(target: HTMLElement, attr: string): { host: HTMLElement; shadow: ShadowRoot } {
  const host = el("div", { [attr]: "" });
  const shadow = host.attachShadow({ mode: "open" });
  shadow.append(el("style", {}, [CHAT_CSS]));
  target.append(host);
  return { host, shadow };
}

/** Widget: botão flutuante no canto (lado da caixa) que abre a janela de conversa. */
export function mountWidget(opts: MountOptions): Mounted {
  const { host, shadow } = shadowHost(opts.target ?? document.body, "data-botbot-widget");
  host.dataset.position = "right";
  const panel = el("div", { class: "bb-panel", id: "bb-panel", hidden: "" });
  const toggle = el(
    "button",
    {
      class: "bb-toggle",
      type: "button",
      "aria-expanded": "false",
      "aria-controls": "bb-panel",
      "aria-label": "Abrir conversa",
    },
    ["💬"],
  );
  toggle.addEventListener("click", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Fechar conversa" : "Abrir conversa");
    toggle.textContent = open ? "×" : "💬";
  });
  shadow.append(el("div", { class: "bb-launcher" }, [panel, toggle]));
  const chat = mountChat({
    root: panel,
    apiBase: opts.apiBase,
    publicKey: opts.publicKey,
    mode: "widget",
    ...(opts.deps ? { deps: opts.deps } : {}),
    onInbox: (look) => {
      host.dataset.position = look.position === "left" ? "left" : "right";
      host.style.setProperty("--bb-accent", safeColor(look.color, "#2563eb"));
      toggle.setAttribute("aria-label", `Abrir conversa: ${look.title ?? "atendimento"}`);
    },
  });
  return {
    element: host,
    ready: chat.ready,
    destroy() {
      chat.destroy();
      host.remove();
    },
  };
}

/** Página pública: a conversa em tela cheia. */
export function mountPage(opts: MountOptions): Mounted {
  const { host, shadow } = shadowHost(opts.target ?? document.body, "data-botbot-page");
  const root = el("div", { class: "bb-page" });
  shadow.append(root);
  const chat = mountChat({
    root,
    apiBase: opts.apiBase,
    publicKey: opts.publicKey,
    mode: "page",
    ...(opts.deps ? { deps: opts.deps } : {}),
  });
  return {
    element: host,
    ready: chat.ready,
    destroy() {
      chat.destroy();
      host.remove();
    },
  };
}
