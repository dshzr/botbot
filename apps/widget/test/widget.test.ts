// @vitest-environment happy-dom
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildScripts } from "../build.mjs";
import { type ChatDeps, mountChat, storageKey } from "../src/chat.ts";
import { mountWidget } from "../src/launcher.ts";

const API = "https://api.exemplo.com";
const KEY = "chave-publica-da-caixa";
const TOKEN = "t".repeat(43);

type Call = { url: string; init: RequestInit };

/** WebSocket falso controlado pelo teste. */
class FakeSocket {
  static all: FakeSocket[] = [];
  sent: string[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  frame(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const XSS = '<img src=x onerror="window.__pwned=1">';

function serverMessage(over: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(),
    conversationId: "c1",
    direction: "out",
    author: "atendente",
    kind: "text",
    text: "Olá!",
    mediaId: null,
    createdAt: "2026-12-14T10:00:00.000Z",
    ...over,
  };
}

let calls: Call[];
let timers: { fn: () => void; ms: number }[];
let routes: (call: Call) => Response | undefined;

function deps(): ChatDeps {
  return {
    fetch: (async (url: string, init: RequestInit = {}) => {
      const call = { url: String(url), init };
      calls.push(call);
      return routes(call) ?? json(404, { error: "nao_achou" });
    }) as unknown as typeof fetch,
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    storage: window.localStorage,
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout: () => {},
    randomId: () => "11111111-1111-4111-8111-111111111111",
  };
}

const defaultRoutes = (call: Call): Response | undefined => {
  if (call.url.endsWith("/session")) {
    return json(
      200,
      {
        visitorToken: TOKEN,
        conversationId: "c1",
        inbox: { title: XSS, color: "#0a7", position: "left", greeting: XSS },
      },
      { "x-visitor-token": TOKEN },
    );
  }
  if (call.url.includes("/messages") && (call.init.method ?? "GET") === "GET") {
    return json(200, { messages: [serverMessage({ text: XSS })] });
  }
  if (call.url.endsWith("/messages")) {
    return json(201, { messageId: "m-novo", conversationId: "c1" });
  }
  return undefined;
};

const headerOf = (call: Call, name: string) => new Headers(call.init.headers).get(name);

beforeEach(() => {
  calls = [];
  timers = [];
  routes = defaultRoutes;
  FakeSocket.all = [];
  window.localStorage.clear();
  document.body.replaceChildren();
});

afterEach(() => {
  document.body.replaceChildren();
});

async function mounted() {
  const root = document.createElement("div");
  document.body.append(root);
  const chat = mountChat({ root, apiBase: API, publicKey: KEY, mode: "page", deps: deps() });
  await chat.ready;
  return { root, chat };
}

describe("chat do visitante", () => {
  it("texto do servidor com <img onerror> aparece como texto, sem virar HTML", async () => {
    const { root } = await mounted();
    expect(root.querySelector("img")).toBeNull();
    expect(root.textContent).toContain(XSS);
    // título, saudação e mensagem do histórico: todos como texto
    expect(root.textContent?.split(XSS).length).toBeGreaterThanOrEqual(4);
    const ws = FakeSocket.all[0];
    ws?.open();
    ws?.frame({ type: "message", payload: serverMessage({ text: `${XSS} pelo socket` }) });
    expect(root.querySelector("img")).toBeNull();
    expect(root.textContent).toContain(`${XSS} pelo socket`);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("guarda o token no localStorage por caixa e o manda só no cabeçalho", async () => {
    window.localStorage.setItem(storageKey(KEY), "antigo-".padEnd(43, "x"));
    await mounted();
    const session = calls.find((c) => c.url.endsWith("/session"));
    expect(session && headerOf(session, "x-visitor-token")).toBe("antigo-".padEnd(43, "x"));
    expect(window.localStorage.getItem(storageKey(KEY))).toBe(TOKEN);
    expect(storageKey(KEY)).toContain(KEY);
    for (const c of calls) expect(c.url).not.toContain(TOKEN);
    const ws = FakeSocket.all[0];
    expect(ws?.url).toBe(`wss://api.exemplo.com/api/public/ws?inbox=${KEY}`);
    expect(ws?.url).not.toContain(TOKEN);
    ws?.open();
    expect(ws?.sent).toEqual([JSON.stringify({ type: "auth", token: TOKEN })]);
  });

  it("envia o texto com o campo isca escondido e o clientId; mostra a mensagem enviada", async () => {
    const { root } = await mounted();
    const trap = root.querySelector<HTMLInputElement>('input[name="website"]');
    expect(trap).not.toBeNull();
    expect(trap?.tabIndex).toBe(-1);
    expect(trap?.getAttribute("autocomplete")).toBe("off");
    expect(trap?.closest("[aria-hidden='true']")).not.toBeNull();
    const input = root.querySelector<HTMLTextAreaElement>("textarea");
    const form = root.querySelector("form");
    if (!input || !form) throw new Error("sem formulário");
    input.value = "  quero um orçamento  ";
    form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    const post = calls.find((c) => c.url.endsWith("/messages") && c.init.method === "POST");
    expect(post).toBeDefined();
    expect(JSON.parse(String(post?.init.body))).toEqual({
      text: "quero um orçamento",
      website: "",
      clientId: "11111111-1111-4111-8111-111111111111",
    });
    expect(post && headerOf(post, "x-visitor-token")).toBe(TOKEN);
    expect(post && headerOf(post, "content-type")).toBe("application/json");
    expect(root.textContent).toContain("quero um orçamento");
    expect(input.value).toBe("");
  });

  it("enviar antes da sessão abrir espera o token em vez de mandar sem ele", async () => {
    let openSession = () => {};
    const gate = new Promise<void>((resolve) => {
      openSession = resolve;
    });
    const slowDeps = deps();
    const fastFetch = slowDeps.fetch;
    slowDeps.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/session")) await gate;
      return fastFetch(url, init);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    const chat = mountChat({ root, apiBase: API, publicKey: KEY, mode: "page", deps: slowDeps });
    const input = root.querySelector<HTMLTextAreaElement>("textarea");
    if (!input) throw new Error("sem campo");
    input.value = "cheguei cedo";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.some((c) => c.init.method === "POST" && c.url.endsWith("/messages"))).toBe(false);
    openSession();
    await chat.ready;
    await new Promise((r) => setTimeout(r, 0));
    const post = calls.find((c) => c.url.endsWith("/messages") && c.init.method === "POST");
    expect(post && headerOf(post, "x-visitor-token")).toBe(TOKEN);
    expect(root.textContent).toContain("cheguei cedo");
  });

  it("429 mostra o aviso de calma para o visitante", async () => {
    const { root } = await mounted();
    routes = (call) =>
      call.init.method === "POST" && call.url.endsWith("/messages")
        ? json(429, { error: "muitas_mensagens", message: "Muitas mensagens, espere um pouco" })
        : defaultRoutes(call);
    const input = root.querySelector<HTMLTextAreaElement>("textarea");
    if (!input) throw new Error("sem campo");
    input.value = "oi";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(root.textContent).toContain("Muitas mensagens, espere um pouco");
  });

  it("reconecta com espera crescente e busca o que perdeu com after=", async () => {
    await mounted();
    const first = FakeSocket.all[0];
    first?.open();
    first?.frame({ type: "ready" });
    first?.drop();
    expect(timers.at(-1)?.ms).toBe(1000);
    timers.at(-1)?.fn();
    const second = FakeSocket.all[1];
    expect(second).toBeDefined();
    second?.drop();
    expect(timers.at(-1)?.ms).toBe(2000);
    timers.at(-1)?.fn();
    const third = FakeSocket.all[2];
    third?.open();
    const before = calls.length;
    third?.frame({ type: "ready" });
    await new Promise((r) => setTimeout(r, 0));
    const catchUp = calls.slice(before).find((c) => c.url.includes("/messages?after="));
    expect(catchUp?.url).toBe(
      `${API}/api/public/chat/${KEY}/messages?after=${encodeURIComponent("2026-12-14T10:00:00.000Z")}`,
    );
    // depois de conectar, a espera volta ao começo
    third?.drop();
    expect(timers.at(-1)?.ms).toBe(1000);
  });

  it("não repete a mensagem que chega pelo socket e pela busca", async () => {
    const { root } = await mounted();
    const ws = FakeSocket.all[0];
    ws?.open();
    const again = serverMessage({ text: "única" });
    ws?.frame({ type: "message", payload: again });
    ws?.frame({ type: "message", payload: again });
    expect(root.textContent?.split("única").length).toBe(2);
  });
});

describe("botão do widget", () => {
  it("abre o painel e fica no lado configurado, sem HTML do servidor", async () => {
    const host = mountWidget({ apiBase: API, publicKey: KEY, deps: deps() });
    await host.ready;
    const shadow = host.element.shadowRoot;
    expect(shadow).not.toBeNull();
    const button = shadow?.querySelector("button[aria-expanded]");
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    (button as HTMLButtonElement).click();
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(host.element.dataset.position).toBe("left");
    expect(shadow?.querySelector("img")).toBeNull();
  });
});

describe("pacote", () => {
  it("widget.js e page.js ficam abaixo de 40 KB com gzip, sem React e sem innerHTML", async () => {
    const out = await buildScripts({ write: false });
    for (const name of ["widget.js", "page.js"]) {
      const code = out[name];
      expect(code, name).toBeDefined();
      const gz = gzipSync(code ?? "").length;
      expect(gz, name).toBeLessThan(40 * 1024);
      expect(code).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|react/i);
    }
  });
});
