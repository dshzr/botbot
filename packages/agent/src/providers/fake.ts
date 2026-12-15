import { MockLanguageModelV4 } from "ai/test";
import { model } from "./http.ts";
import type {
  AgentAttemptRequest,
  AgentAttemptResult,
  AgentProvider,
  AiSdkProvider,
} from "./types.ts";

type CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0];
type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

export const FAKE_MODEL_ID = "eco";

const usage: GenerateResult["usage"] = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Decision =
  { kind: "text"; text: string } | { kind: "tool"; toolName: string; id: string; input: string };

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
 * - `#ferramenta:<nome> {json}` e a última mensagem do prompt é do usuário → chama `<nome>` com o
 *   JSON (ou `{}` sem JSON válido);
 * - senão (inclusive depois do resultado da ferramenta) → `"eco: <última mensagem do usuário>"`.
 */
function decide(options: CallOptions): Decision {
  const text = lastUserText(options.prompt);
  if (text.includes("#falha")) throw new Error("falha simulada do provedor fake");
  const tool = /#ferramenta:([A-Za-z0-9_-]+)(?:\s+(\{.*?\}))?/s.exec(text);
  const last = options.prompt[options.prompt.length - 1];
  if (tool?.[1] && last?.role === "user") {
    let input = "{}";
    try {
      if (tool[2]) input = JSON.stringify(JSON.parse(tool[2]));
    } catch {
      // JSON inválido: chama com `{}`
    }
    return { kind: "tool", toolName: tool[1], id: `fake-call-${options.prompt.length}`, input };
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
            content: [
              { type: "tool-call", toolCallId: d.id, toolName: d.toolName, input: d.input },
            ],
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
          { type: "tool-call", toolCallId: d.id, toolName: d.toolName, input: d.input },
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
export function fakeProvider(): AiSdkProvider {
  return {
    type: "ai-sdk",
    listModels: async () => [
      model(FAKE_MODEL_ID, { label: "Eco (teste)", contextTokens: 8192, tools: true }),
    ],
    testConnection: async () => ({ ok: true }),
    languageModel: (modelId) => fakeLanguageModel(modelId),
  };
}

/** Cabeçalhos do bloco novo: turno de atendimento e turno do Copiloto. */
const NEW_HEADERS = [
  "# Mensagens novas do contato (responda a elas)\n",
  "# Mensagem nova do dono (responda a ela)\n",
];

/** Mensagens novas: o que vem depois do último cabeçalho do bloco novo, sem os rótulos. */
function newBlock(transcript: string): string {
  let start = 0;
  for (const h of NEW_HEADERS) {
    const i = transcript.lastIndexOf(h);
    if (i >= 0) start = Math.max(start, i + h.length);
  }
  return transcript
    .slice(start)
    .split("\n")
    .map((l) => l.replace(/^\[(?:contato|dono|sistema)\]\s*/, ""))
    .join("\n")
    .trim();
}

/**
 * Provedor-agente de testes: entende `#ferramenta:nome {json}` (chama a ferramenta), `#erro`
 * (lança) e `#lento` (espera o cancelamento); senão responde `"eco: <mensagens novas>"`.
 */
export function fakeAgentProvider(): AgentProvider {
  return {
    type: "agent",
    listModels: async () => [
      model(FAKE_MODEL_ID, { label: "Agente (teste)", contextTokens: 8192, tools: true }),
    ],
    testConnection: async () => ({ ok: true }),
    runAttempt: async (req: AgentAttemptRequest): Promise<AgentAttemptResult> => {
      const text = newBlock(req.transcript);
      if (text.includes("#erro")) throw new Error("falha simulada do agente fake");
      if (text.includes("#lento")) {
        await new Promise<void>((_, reject) => {
          const fail = () => reject(req.signal.reason ?? new Error("cancelado"));
          if (req.signal.aborted) fail();
          req.signal.addEventListener("abort", fail, { once: true });
        });
      }
      const call = /#ferramenta:([A-Za-z0-9_-]+)(?:\s+(\{.*\}))?/s.exec(text);
      if (call?.[1]) {
        const tool = req.tools.find((t) => t.name === call[1]);
        if (tool) {
          let input: unknown = {};
          try {
            input = call[2] ? JSON.parse(call[2]) : {};
          } catch {
            // JSON inválido: chama com `{}`
          }
          await tool.execute(input);
        }
      }
      return {
        text: `eco: ${text}`,
        hitStepLimit: false,
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };
}
