/**
 * Leitor de Server-Sent Events para respostas de `fetch` (o `EventSource` não faz POST).
 * Segue o formato do padrão HTML: linhas terminadas em LF, CRLF ou CR; `:` no começo é
 * comentário (os `: ping` da API); `data` em várias linhas é juntado com `\n`; uma linha em
 * branco entrega o evento. Bloco sem `data` não vira evento.
 */

export type SseEvent = { event: string; data: string };

export type SseParser = {
  /** Texto já decodificado, cortado em qualquer ponto. */
  push(chunk: string): void;
  /** Fim do stream: um bloco sem a linha em branco final é descartado (como no padrão). */
  end(): void;
};

export function createSseParser(onEvent: (event: SseEvent) => void): SseParser {
  let buffer = "";
  /** O pedaço anterior terminou em CR: um LF no começo do próximo é o mesmo fim de linha. */
  let skipLeadingLf = false;
  let eventName = "";
  let data: string[] = [];

  function dispatch() {
    if (data.length > 0) onEvent({ event: eventName || "message", data: data.join("\n") });
    eventName = "";
    data = [];
  }

  function line(text: string) {
    if (text === "") return dispatch();
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") eventName = value;
    else if (field === "data") data.push(value);
    // `id`, `retry` e campos desconhecidos não interessam aqui.
  }

  return {
    push(chunk) {
      // Pedaço vazio não muda nada (nem a metade pendente de um CRLF).
      if (chunk === "") return;
      let text = chunk;
      if (skipLeadingLf && text.startsWith("\n")) text = text.slice(1);
      skipLeadingLf = false;
      buffer += text;
      for (;;) {
        const match = /\r\n|\r|\n/.exec(buffer);
        if (!match) break;
        // CR no fim do que chegou até agora: pode ser metade de um CRLF.
        if (match[0] === "\r" && match.index === buffer.length - 1) skipLeadingLf = true;
        line(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
      }
    },
    end() {
      buffer = "";
      eventName = "";
      data = [];
    },
  };
}

/** Eventos de um corpo em stream, na ordem em que chegam (UTF-8 cortado é tratado). */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const queue: SseEvent[] = [];
  const parser = createSseParser((e) => queue.push(e));
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        parser.push(decoder.decode());
        parser.end();
        yield* queue.splice(0);
        return;
      }
      parser.push(decoder.decode(value, { stream: true }));
      yield* queue.splice(0);
    }
  } finally {
    reader.releaseLock();
  }
}
