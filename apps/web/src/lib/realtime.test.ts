import { describe, expect, it } from "vitest";
import { parseFrame, RealtimeClient, type RealtimeEvent, wsUrl } from "./realtime";

class FakeSocket {
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closed: number | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  close(code?: number) {
    this.closed = code ?? 1000;
  }
  send(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const client = new RealtimeClient({
    url: "ws://api/api/ws",
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    clearTimer: () => {},
  });
  return { client, sockets, timers };
}

describe("parseFrame", () => {
  it("reconhece ready e eventos conhecidos, ignora o resto", () => {
    expect(parseFrame('{"type":"ready"}')).toBe("ready");
    expect(
      parseFrame(
        '{"type":"conversation.handoff","workspaceId":"w","payload":{"conversationId":"c","reason":"x"}}',
      ),
    ).toEqual({ type: "conversation.handoff", payload: { conversationId: "c", reason: "x" } });
    expect(parseFrame('{"type":"outro","payload":{}}')).toBeNull();
    expect(parseFrame("não é json")).toBeNull();
    expect(parseFrame('{"type":"message.created"}')).toBeNull();
  });
});

describe("wsUrl", () => {
  it("usa a base informada ou a origem da página", () => {
    expect(wsUrl("http://localhost:3201/", { protocol: "http:", host: "x" })).toBe(
      "ws://localhost:3201/api/ws",
    );
    expect(wsUrl("", { protocol: "https:", host: "painel.loja.com" })).toBe(
      "wss://painel.loja.com/api/ws",
    );
  });
});

describe("RealtimeClient", () => {
  it("entrega eventos, reconecta com espera crescente e avisa que reconectou", () => {
    const { client, sockets, timers } = setup();
    const events: RealtimeEvent[] = [];
    const ready: boolean[] = [];
    client.onEvent((e) => events.push(e));
    client.onReady((r) => ready.push(r));
    client.start();
    expect(sockets).toHaveLength(1);

    sockets[0]?.send({ type: "ready" });
    sockets[0]?.send({
      type: "conversation.state",
      workspaceId: "w",
      payload: { conversationId: "c", state: "humano" },
    });
    expect(ready).toEqual([false]);
    expect(events).toHaveLength(1);

    sockets[0]?.onclose?.({});
    sockets[0]?.onclose?.({});
    expect(timers.map((t) => t.ms)).toEqual([1000]);
    timers[0]?.fn();
    expect(sockets).toHaveLength(2);
    sockets[1]?.onclose?.({});
    expect(timers.map((t) => t.ms)).toEqual([1000, 2000]);
    timers[1]?.fn();
    sockets[2]?.send({ type: "ready" });
    expect(ready).toEqual([false, true]);
    // Depois do `ready` a espera volta ao começo.
    sockets[2]?.onclose?.({});
    expect(timers.at(-1)?.ms).toBe(1000);
  });

  it("stop fecha o socket e não reconecta", () => {
    const { client, sockets, timers } = setup();
    client.start();
    client.stop();
    expect(sockets[0]?.closed).toBe(1000);
    sockets[0]?.onclose?.({});
    expect(timers).toHaveLength(0);
  });
});
