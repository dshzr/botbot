import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { guardedFetch, type NodeEnv, OPENAI_BASE_URL, type ProviderRecord } from "@botbot/agent";
import { type EmbeddingModel, embedMany } from "ai";

/** Dimensão fixa da coluna `knowledge_chunks.embedding` (índice HNSW exige tamanho único). */
export const EMBEDDING_DIMS = 1024;
/** Textos por chamada ao serviço de embeddings. */
export const EMBED_BATCH_SIZE = 32;
const FAKE_MODEL_NAME = "fake";

export type EmbeddingTarget =
  | { kind: "ollama-local"; model: string }
  | { kind: "provider"; provider: ProviderRecord; model: string };

export type Embedder = {
  model: string;
  /** `signal` cancela a chamada ao serviço (desconexão do cliente, tempo esgotado). */
  embed(texts: string[], opts?: { signal?: AbortSignal }): Promise<number[][]>;
};

export type EmbeddingErrorCode = "dimensao_errada" | "indisponivel" | "sem_suporte";

export class EmbeddingError extends Error {
  override name = "EmbeddingError";
  readonly code: EmbeddingErrorCode;
  /** Status HTTP da resposta do serviço, quando houve (nunca o corpo nem a chave). */
  readonly statusCode?: number;
  constructor(code: EmbeddingErrorCode, message: string, statusCode?: number) {
    super(message);
    this.code = code;
    if (statusCode !== undefined) this.statusCode = statusCode;
  }
}

const MESSAGES: Record<EmbeddingErrorCode, string> = {
  dimensao_errada: `O modelo de embeddings não devolve ${EMBEDDING_DIMS} números por vetor.`,
  indisponivel: "O serviço de embeddings não respondeu. Confira o endereço, a chave e o modelo.",
  sem_suporte: "Este tipo de provedor não oferece embeddings.",
};

/** Hash FNV-1a de 32 bits. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** PRNG mulberry32, semeado por `seed`. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Vetor falso determinístico: soma de um vetor aleatório (semeado pelo modelo e pela palavra)
 * por palavra, normalizado. Mesmo texto e modelo → mesmo vetor; textos com palavras em comum
 * ficam mais próximos (cosseno); o modelo muda o vetor.
 */
export function fakeVector(model: string, text: string): number[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const v = new Array<number>(EMBEDDING_DIMS).fill(0);
  for (const word of new Set(words.length > 0 ? words : [text])) {
    const rand = mulberry32(fnv1a(`${model}\u0000${word}`));
    for (let i = 0; i < EMBEDDING_DIMS; i++) v[i] = (v[i] ?? 0) + (rand() * 2 - 1);
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

type Remote = { model: EmbeddingModel; providerOptions?: Record<string, Record<string, number>> };

function remoteModel(target: EmbeddingTarget, ollamaUrl: string): Remote {
  if (target.kind === "ollama-local") {
    return {
      model: createOpenAICompatible({
        name: "ollama",
        baseURL: ollamaUrl,
        fetch: guardedFetch,
      }).embeddingModel(target.model),
    };
  }
  const rec = target.provider;
  switch (rec.kind) {
    case "openai": {
      if (!rec.secret) throw new EmbeddingError("indisponivel", MESSAGES.indisponivel);
      return {
        model: createOpenAI({
          apiKey: rec.secret,
          baseURL: rec.baseUrl ?? OPENAI_BASE_URL,
          fetch: guardedFetch,
        }).embeddingModel(target.model),
        providerOptions: { openai: { dimensions: EMBEDDING_DIMS } },
      };
    }
    case "google": {
      if (!rec.secret) throw new EmbeddingError("indisponivel", MESSAGES.indisponivel);
      return {
        model: createGoogle({
          apiKey: rec.secret,
          ...(rec.baseUrl ? { baseURL: rec.baseUrl } : {}),
          fetch: guardedFetch,
        }).embeddingModel(target.model),
        providerOptions: { google: { outputDimensionality: EMBEDDING_DIMS } },
      };
    }
    case "openai_compatible": {
      if (!rec.baseUrl) throw new EmbeddingError("indisponivel", MESSAGES.indisponivel);
      return {
        model: createOpenAICompatible({
          name: "openai_compatible",
          baseURL: rec.baseUrl,
          ...(rec.secret ? { apiKey: rec.secret } : {}),
          fetch: guardedFetch,
        }).embeddingModel(target.model),
      };
    }
    default:
      throw new EmbeddingError("sem_suporte", MESSAGES.sem_suporte);
  }
}

/**
 * Cria o gerador de embeddings. Valida o tipo na criação (`sem_suporte`; `fake` só com
 * `nodeEnv: "test"`). Erros de rede/HTTP viram `indisponivel` sem expor segredo.
 */
export function createEmbedder(
  target: EmbeddingTarget,
  opts: { nodeEnv: NodeEnv; ollamaUrl: string },
): Embedder {
  if (target.kind === "provider" && target.provider.kind === "fake") {
    if (opts.nodeEnv !== "test") {
      throw new EmbeddingError("indisponivel", 'embedder "fake" só existe em NODE_ENV=test');
    }
    const model = target.model || FAKE_MODEL_NAME;
    return { model, embed: async (texts) => texts.map((t) => fakeVector(model, t)) };
  }
  const remote = remoteModel(target, opts.ollamaUrl);
  return {
    model: target.model,
    async embed(texts, opts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
        const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
        let embeddings: number[][];
        try {
          const res = await embedMany({
            model: remote.model,
            values: batch,
            maxRetries: 1,
            ...(opts?.signal ? { abortSignal: opts.signal } : {}),
            ...(remote.providerOptions ? { providerOptions: remote.providerOptions } : {}),
          });
          embeddings = res.embeddings;
        } catch (err) {
          // Detalhes do erro (podem ecoar a chave) ficam de fora da mensagem.
          if (err instanceof EmbeddingError) throw err;
          const status = (err as { statusCode?: unknown } | null)?.statusCode;
          throw new EmbeddingError(
            "indisponivel",
            MESSAGES.indisponivel,
            typeof status === "number" ? status : undefined,
          );
        }
        if (embeddings.length !== batch.length) {
          throw new EmbeddingError("indisponivel", MESSAGES.indisponivel);
        }
        for (const e of embeddings) {
          if (e.length !== EMBEDDING_DIMS) {
            throw new EmbeddingError("dimensao_errada", MESSAGES.dimensao_errada);
          }
        }
        out.push(...embeddings);
      }
      return out;
    },
  };
}
