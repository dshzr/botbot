import type { createProvider, ProviderOptions } from "@botbot/agent";
import type { ChannelRegistry } from "@botbot/channels";
import type { MasterKeys } from "@botbot/core";
import type { Db } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import type { Embedder } from "@botbot/knowledge";
import type { PipelineQueues } from "@botbot/queue";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { TurnAborts } from "./events.ts";

/** Tempos do pipeline; os testes encurtam todos. */
export type PipelineTiming = {
  /** Troca a janela de agrupamento de todas as caixas (testes; o banco exige 1–30 s). */
  groupingWindowMs?: number;
  lockTtlMs: number;
  lockRenewMs: number;
  /** Espera para tentar de novo quando a trava da conversa está com outro worker. */
  lockRetryMs: number;
  outboundBackoffMs: number;
  /** Espera entre tentativas do modelo dentro do `runTurn` (testes: imediata). */
  turnSleep?: (ms: number) => Promise<void>;
};

export const DEFAULT_TIMING: PipelineTiming = {
  lockTtlMs: 90_000,
  lockRenewMs: 30_000,
  lockRetryMs: 2_000,
  outboundBackoffMs: 2_000,
};

/** Pontos de teste para simular uma pessoa assumindo no meio do caminho (produção: vazio). */
export type PipelineHooks = {
  /** Depois das regras de envio relidas e antes de gravar qualquer coisa do turno. */
  beforeCommit?: (conversationId: string) => Promise<void>;
  /** No job `outbound`, antes das regras de envio da hora de entregar. */
  beforeOutboundGate?: (messageId: string) => Promise<void>;
};

export type PipelineDeps = {
  db: Db;
  files: FileStore;
  keys: MasterKeys;
  log: Logger;
  nodeEnv: "development" | "test" | "production";
  ollamaUrl: string;
  embeddingsFake: boolean;
  embedderFor?: (workspaceId: string) => Promise<Embedder>;
  /** Conexão de comandos (trava e eventos). */
  valkey: Redis;
  queues: PipelineQueues;
  channels: ChannelRegistry;
  createProvider: typeof createProvider;
  providerOptions: ProviderOptions;
  eventsChannel: string;
  /** Prefixo das chaves da trava (`<prefixo>:conversation:<id>`). */
  lockPrefix: string;
  timing: PipelineTiming;
  aborts: TurnAborts;
  now: () => Date;
  hooks?: PipelineHooks;
  /** Fetch das ferramentas de conector (testes injetam um com endereços de teste liberados). */
  connectorFetch?: typeof fetch;
};

/**
 * Recorte das dependências do worker para os passos fora do turno (passagem, encerramento). A
 * entrada de mensagens em si mora no `@botbot/channels` (a API também grava); este tipo cabe no
 * `IngestDeps` de lá.
 */
export type IngestDeps = Pick<
  PipelineDeps,
  "db" | "valkey" | "queues" | "eventsChannel" | "log" | "now"
> & { timing?: Pick<PipelineTiming, "groupingWindowMs" | "outboundBackoffMs"> };
