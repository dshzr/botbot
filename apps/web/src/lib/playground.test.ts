import { describe, expect, it, vi } from "vitest";
import { ApiError, navigation } from "./api";
import {
  type ChatEntry,
  type ContactEntry,
  IMAGE_HISTORY_BUDGET,
  MAX_HISTORY_MESSAGES,
  streamPlayground,
  toApiMessages,
} from "./playground";

const at = "2026-12-14T12:00:00.000Z";
const contact = (id: string, text: string, images: ContactEntry["images"] = []): ChatEntry => ({
  kind: "contact",
  id,
  text,
  at,
  images,
});
const reply = (id: string, text: string) =>
  ({ kind: "reply", id, turnId: id, text, handoff: null, close: false, at }) as ChatEntry;
const error = (id: string) =>
  ({ kind: "error", id, turnId: id, message: "falhou", retryable: true }) as ChatEntry;

const img = (chars: number) => ({
  id: "img",
  url: `data:image/png;base64,${"A".repeat(chars)}`,
  mediaType: "image/png",
  name: "x.png",
});

describe("toApiMessages", () => {
  it("converte contato e respostas, pulando erros e respostas vazias", () => {
    expect(
      toApiMessages([
        contact("1", "oi"),
        reply("2", "olá!"),
        error("3"),
        reply("4", ""),
        contact("5", "tudo bem?"),
      ]),
    ).toEqual([
      { role: "contact", text: "oi", at },
      { role: "attendant", text: "olá!", at },
      { role: "contact", text: "tudo bem?", at },
    ]);
  });

  it("manda só as últimas mensagens permitidas", () => {
    const entries = Array.from({ length: MAX_HISTORY_MESSAGES + 7 }, (_, i) =>
      contact(String(i), `m${i}`),
    );
    const out = toApiMessages(entries);
    expect(out).toHaveLength(MAX_HISTORY_MESSAGES);
    expect(out.at(-1)?.text).toBe(`m${MAX_HISTORY_MESSAGES + 6}`);
  });

  it("mantém as imagens mais novas dentro do orçamento e tira as antigas", () => {
    const big = Math.floor(IMAGE_HISTORY_BUDGET * 0.6);
    const out = toApiMessages([
      contact("1", "antiga", [img(big)]),
      contact("2", "nova", [img(big)]),
    ]);
    expect(out[0]?.images).toBeUndefined();
    expect(out[1]?.images).toEqual([{ url: img(big).url, mediaType: "image/png" }]);
  });
});

function sseResponse(chunks: string[], init: ResponseInit = {}) {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const ch of chunks) c.enqueue(enc.encode(ch));
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" }, ...init },
  );
}

describe("streamPlayground", () => {
  const body = { messages: [{ role: "contact" as const, text: "oi", at }] };

  it("entrega os eventos tipados e diz que chegou ao fim", async () => {
    const fetcher = vi.fn(async () =>
      sseResponse([
        'event: step\ndata: {"type":"tool_call","name":"x","input":{},"output":null,"error":null,"ms":3}\n\n',
        ": ping\n\n",
        'event: reply\ndata: {"text":"eco: oi","handoff":null,"close":false}\n\n',
        'event: usage\ndata: {"inputTokens":1,"outputTokens":2,"model":"eco","usedFallback":false}\n\n',
        "event: done\ndata: {}\n\n",
      ]),
    );
    const seen: string[] = [];
    const result = await streamPlayground("abc", body, {
      onEvent: (e) => seen.push(e.type),
      fetcher,
    });
    expect(result).toEqual({ completed: true });
    expect(seen).toEqual(["step", "reply", "usage"]);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/attendants/abc/playground");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(body);
  });

  it("stream sem `done` → completed false", async () => {
    const fetcher = async () =>
      sseResponse(['event: step\ndata: {"type":"tool_call","name":"x"}\n\n']);
    await expect(streamPlayground("abc", body, { onEvent: () => {}, fetcher })).resolves.toEqual({
      completed: false,
    });
  });

  it("409 antes do stream vira ApiError com o código", async () => {
    const fetcher = async () =>
      new Response(JSON.stringify({ error: "attendant_not_ready" }), { status: 409 });
    const err = await streamPlayground("abc", body, { onEvent: () => {}, fetcher }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "attendant_not_ready" });
  });

  it("401 manda para /entrar", async () => {
    const toLogin = vi.spyOn(navigation, "toLogin").mockImplementation(() => {});
    const fetcher = async () =>
      new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    await expect(streamPlayground("abc", body, { onEvent: () => {}, fetcher })).rejects.toThrow();
    expect(toLogin).toHaveBeenCalled();
    toLogin.mockRestore();
  });

  it("falha de rede vira network_error; aborto continua AbortError", async () => {
    const offline = async () => {
      throw new TypeError("failed to fetch");
    };
    await expect(
      streamPlayground("abc", body, { onEvent: () => {}, fetcher: offline }),
    ).rejects.toMatchObject({ code: "network_error" });

    const controller = new AbortController();
    controller.abort();
    const aborting = async () => {
      throw new DOMException("aborted", "AbortError");
    };
    await expect(
      streamPlayground("abc", body, {
        onEvent: () => {},
        fetcher: aborting,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
