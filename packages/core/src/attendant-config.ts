import { z } from "zod";

/**
 * Configuração de um atendente (jsonb em `attendant_versions.config`).
 * Todo campo tem padrão, para que configs antigas continuem válidas quando campos novos
 * forem adicionados. Campos desconhecidos são removidos (padrão do `z.object`).
 */

export const UNKNOWN_ANSWER_MESSAGE =
  "Não tenho essa informação agora. Vou chamar uma pessoa para te ajudar.";

const defaultInstructions = (name: string): string =>
  name.trim()
    ? `Você é ${name.trim()}, um atendente virtual. Responda de forma clara e útil. Se não souber a resposta, diga que não sabe e chame uma pessoa.`
    : "Você é um atendente virtual. Responda de forma clara e útil. Se não souber a resposta, diga que não sabe e chame uma pessoa.";

const stringList = z.array(z.string().min(1)).default([]);

const PromptSchema = z.object({
  instructions: z.string().default(defaultInstructions("")),
  tone: z.enum(["formal", "neutro", "descontraido"]).default("neutro"),
  language: z.string().min(1).default("pt-BR"),
  welcomeMessage: z.string().nullable().default(null),
  unknownAnswerMessage: z.string().min(1).default(UNKNOWN_ANSWER_MESSAGE),
});

const ToolsSchema = z.object({
  builtin: z
    .object({
      searchFaq: z.boolean().default(true),
      handoff: z.boolean().default(true),
      closeConversation: z.boolean().default(false),
    })
    .prefault({}),
  connectorToolIds: stringList,
});

const ModelSchema = z.object({
  providerId: z.string().min(1).nullable().default(null),
  model: z.string().min(1).nullable().default(null),
  effort: z.enum(["low", "medium", "high"]).nullable().default(null),
  maxOutputTokens: z.number().int().min(64).max(32000).default(1024),
  fallback: z
    .object({ providerId: z.string().min(1), model: z.string().min(1) })
    .nullable()
    .default(null),
});

const MultimodalSchema = z.object({
  images: z.boolean().default(false),
  audioTranscription: z.boolean().default(false),
  documents: z.enum(["ignore", "acknowledge"]).default("ignore"),
});

const SafetySchema = z.object({
  maxMessagesPerContactPerHour: z.number().int().min(1).default(30),
  handoff: z
    .object({
      onExplicitRequest: z.boolean().default(true),
      keywords: stringList,
      // 1: a mensagem padrão de "não sei" já promete chamar uma pessoa.
      afterUnknownAnswers: z.number().int().min(1).max(10).default(1),
      onToolFailure: z.boolean().default(true),
    })
    .prefault({}),
  forbiddenTopics: stringList,
  farewellMessage: z.string().nullable().default(null),
});

export const AttendantConfigSchema = z.object({
  prompt: PromptSchema.prefault({}),
  tools: ToolsSchema.prefault({}),
  knowledge: z.object({ faqIds: stringList }).prefault({}),
  inboxes: z.object({ inboxIds: stringList }).prefault({}),
  model: ModelSchema.prefault({}),
  multimodal: MultimodalSchema.prefault({}),
  safety: SafetySchema.prefault({}),
  access: z.object({ ownerOnly: z.literal(true).default(true) }).prefault({}),
});

export type AttendantConfig = z.infer<typeof AttendantConfigSchema>;

/** Config completa e válida para um atendente novo (ainda sem provedor/modelo). */
export function defaultAttendantConfig(name: string): AttendantConfig {
  const config = AttendantConfigSchema.parse({});
  config.prompt.instructions = defaultInstructions(name);
  return config;
}
