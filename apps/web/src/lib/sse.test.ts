import { describe, expect, it } from "vitest";
import { createSseParser, readSse, type SseEvent } from "./sse";

function parseAll(chunks: string[]): SseEvent[] {
  const events: SseEvent[] = [];
  const parser = createSseParser((e) => events.push(e));
  for (const c of chunks) parser.push(c);
  parser.end();
  return events;
}

function streamOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === "string" ? enc.encode(c) : c);
      controller.close();
    },
  });
}

describe("createSseParser", () => {
  it("lê eventos com nome e dados", () => {
    expect(parseAll(['event: reply\ndata: {"text":"oi"}\n\nevent: done\ndata: {}\n\n'])).toEqual([
      { event: "reply", data: '{"text":"oi"}' },
      { event: "done", data: "{}" },
    ]);
  });

  it("junta pedaços cortados em qualquer ponto", () => {
    const raw = 'event: step\ndata: {"name":"x"}\n\nevent: done\ndata: {}\n\n';
    for (let cut = 1; cut < raw.length; cut++) {
      expect(parseAll([raw.slice(0, cut), raw.slice(cut)])).toEqual([
        { event: "step", data: '{"name":"x"}' },
        { event: "done", data: "{}" },
      ]);
    }
    expect(parseAll(raw.split(""))).toHaveLength(2);
  });

  it("ignora comentários (ping) e campos desconhecidos", () => {
    expect(parseAll([": ping\n\n", "retry: 10\nfoo: bar\nevent: done\ndata: {}\n\n"])).toEqual([
      { event: "done", data: "{}" },
    ]);
  });

  it("junta várias linhas data com \\n", () => {
    expect(parseAll(["data: a\ndata: b\ndata:c\n\n"])).toEqual([
      { event: "message", data: "a\nb\nc" },
    ]);
  });

  it("aceita CRLF e CR, inclusive com o CRLF cortado entre pedaços", () => {
    expect(parseAll(["event: a\r\ndata: 1\r", "\n\r\nevent: b\rdata: 2\r\r"])).toEqual([
      { event: "a", data: "1" },
      { event: "b", data: "2" },
    ]);
  });

  it("pedaço vazio entre o CR e o LF não quebra o CRLF", () => {
    expect(parseAll(["data: 1\r", "", "\ndata: 2\r\n\r\n"])).toEqual([
      { event: "message", data: "1\n2" },
    ]);
  });

  it("não emite bloco sem data nem o último bloco sem linha em branco", () => {
    expect(parseAll(["event: vazio\n\nevent: x\ndata: incompleto"])).toEqual([]);
  });

  it("tira só um espaço depois dos dois-pontos", () => {
    expect(parseAll(["data:  dois espaços\n\n"])).toEqual([
      { event: "message", data: " dois espaços" },
    ]);
  });
});

describe("readSse", () => {
  it("decodifica UTF-8 cortado no meio de um caractere", async () => {
    const bytes = new TextEncoder().encode("event: reply\ndata: ação\n\n");
    const at = bytes.indexOf(0xc3) + 1; // no meio do "ç"
    const events: SseEvent[] = [];
    for await (const e of readSse(streamOf([bytes.slice(0, at), bytes.slice(at)]))) events.push(e);
    expect(events).toEqual([{ event: "reply", data: "ação" }]);
  });

  it("entrega os eventos na ordem em que chegam", async () => {
    const events: string[] = [];
    for await (const e of readSse(
      streamOf(["event: step\ndata: 1\n\n: ping\n\n", "event: reply\nda", "ta: 2\n\n"]),
    )) {
      events.push(`${e.event}:${e.data}`);
    }
    expect(events).toEqual(["step:1", "reply:2"]);
  });
});
