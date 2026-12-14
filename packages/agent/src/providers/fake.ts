import { MockLanguageModelV4 } from "ai/test";
import { model } from "./http.ts";
import type { ModelProvider } from "./types.ts";

type CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0];
type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

export const FAKE_MODEL_ID = "eco";

const usage: GenerateResult["usage"] = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Decision = { kind: "text"; text: string } | { kind: "tool"; toolName: string; id: string };

function lastUserText(prompt: CallOptions["prompt"]): string {
  for (let i = prompt.length - 1; i >= 0; i--) {
    const msg = prompt[i];
    if (msg?.role !== "user") continue;
    return msg.content
      .map((p) => (p.type === "text" ? p.text : ""))
      .join("")
      .trim();
  }
  return "";
}

/**
 * Regras do modelo falso (determinístico):
 * - `#falha` na última mensagem do usuário → lança erro;
 * - `#ferramenta:<nome>` e a última mensagem do prompt é do usuário → chama `<nome>` com `{}`;
 * - senão (inclusive depois do resultado da ferramenta) → `"eco: <última mensagem do usuário>"`.
 */
function decide(options: CallOptions): Decision {
  const text = lastUserText(options.prompt);
  if (text.includes("#falha")) throw new Error("falha simulada do provedor fake");
  const tool = /#ferramenta:([A-Za-z0-9_-]+)/.exec(text);
  const last = options.prompt[options.prompt.length - 1];
  if (tool?.[1] && last?.role === "user") {
    return { kind: "tool", toolName: tool[1], id: `fake-call-${options.prompt.length}` };
  }
  return { kind: "text", text: `eco: ${text}` };
}

function fakeLanguageModel(modelId: string) {
  return new MockLanguageModelV4({
    provider: "fake",
    modelId,
    doGenerate: async (options): Promise<GenerateResult> => {
      const d = decide(options);
      return d.kind === "tool"
        ? {
            content: [{ type: "tool-call", toolCallId: d.id, toolName: d.toolName, input: "{}" }],
            finishReason: { unified: "tool-calls", raw: undefined },
            usage,
            warnings: [],
          }
        : {
            content: [{ type: "text", text: d.text }],
            finishReason: { unified: "stop", raw: undefined },
            usage,
            warnings: [],
          };
    },
    doStream: async (options): Promise<StreamResult> => {
      const d = decide(options);
      const parts: StreamPart[] = [{ type: "stream-start", warnings: [] }];
      if (d.kind === "tool") {
        parts.push(
          { type: "tool-call", toolCallId: d.id, toolName: d.toolName, input: "{}" },
          { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
        );
      } else {
        parts.push(
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: d.text },
          { type: "text-end", id: "t1" },
          { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
        );
      }
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            for (const p of parts) controller.enqueue(p);
            controller.close();
          },
        }),
      };
    },
  });
}

/** Provedor de testes/E2E. Só é criado com `nodeEnv: "test"` (ver registry). */
export function fakeProvider(): ModelProvider {
  return {
    listModels: async () => [
      model(FAKE_MODEL_ID, { label: "Eco (teste)", contextTokens: 8192, tools: true }),
    ],
    testConnection: async () => ({ ok: true }),
    languageModel: (modelId) => fakeLanguageModel(modelId),
  };
}
