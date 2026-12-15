import { type AttendantConfig, AttendantConfigSchema } from "@botbot/core/attendant-config";
import type { AttendantDetail, AttendantStatus } from "@/lib/attendants";

/**
 * Estado do editor e as regras puras dele: rascunho ↔ payload do PUT, "alterações não
 * salvas", validação no cliente e erros por campo (caminho em pontos, como a API devolve).
 */

/** O que o editor altera: campos do atendente + config. `avatarUrl` vazio = sem foto. */
export type Draft = {
  name: string;
  avatarUrl: string;
  status: AttendantStatus;
  config: AttendantConfig;
};

/**
 * Corpo do PUT /api/attendants/:id. Sem `inboxes`: quem diz qual atendente responde é a caixa
 * (`inboxes.attendant_id`, R-X); a seção "Caixas de entrada" salva direto pela API das caixas.
 */
export type Payload = {
  name: string;
  avatarUrl: string | null;
  status: AttendantStatus;
  config: Omit<AttendantConfig, "inboxes">;
};

/** Erros por campo: `name`, `avatarUrl` ou caminho da config (`model.maxOutputTokens`). */
export type FieldErrors = Record<string, string>;

export const SECTIONS = [
  { id: "prompt", label: "Prompt" },
  { id: "ferramentas", label: "Ferramentas" },
  { id: "conhecimento", label: "Conhecimento" },
  { id: "caixas", label: "Caixas de entrada" },
  { id: "modelo", label: "Modelo" },
  { id: "multimodal", label: "Multimodal" },
  { id: "seguranca", label: "Segurança" },
  { id: "acesso", label: "Acesso" },
  { id: "versoes", label: "Versões" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

const SECTION_OF_CONFIG_KEY: Record<keyof AttendantConfig, SectionId> = {
  prompt: "prompt",
  tools: "ferramentas",
  knowledge: "conhecimento",
  inboxes: "caixas",
  model: "modelo",
  multimodal: "multimodal",
  safety: "seguranca",
  access: "acesso",
};

export function sectionOfPath(path: string): SectionId {
  const head = path.split(".")[0] as keyof AttendantConfig;
  return SECTION_OF_CONFIG_KEY[head] ?? "prompt";
}

export function draftFromDetail(d: AttendantDetail): Draft {
  return {
    name: d.name,
    avatarUrl: d.avatarUrl ?? "",
    status: d.status,
    config: structuredClone(d.config),
  };
}

const cleanList = (list: string[]) => list.map((s) => s.trim()).filter((s) => s !== "");
const textOrNull = (s: string | null) => (s && s.trim() !== "" ? s : null);
const idOrNull = (s: string | null) => (s && s.trim() !== "" ? s.trim() : null);

/** Rascunho → corpo do PUT: listas sem itens vazios, textos opcionais vazios viram `null`. */
export function toPayload(draft: Draft): Payload {
  const { inboxes: _inboxes, ...c } = structuredClone(draft.config);
  c.prompt.welcomeMessage = textOrNull(c.prompt.welcomeMessage);
  c.safety.farewellMessage = textOrNull(c.safety.farewellMessage);
  c.safety.forbiddenTopics = cleanList(c.safety.forbiddenTopics);
  c.safety.handoff.keywords = cleanList(c.safety.handoff.keywords);
  c.tools.connectorToolIds = cleanList(c.tools.connectorToolIds);
  c.knowledge.faqIds = cleanList(c.knowledge.faqIds);
  c.model.providerId = idOrNull(c.model.providerId);
  c.model.model = idOrNull(c.model.model);
  if (c.model.fallback) {
    c.model.fallback = {
      providerId: c.model.fallback.providerId.trim(),
      model: c.model.fallback.model.trim(),
    };
  }
  return {
    name: draft.name.trim(),
    avatarUrl: draft.avatarUrl.trim() === "" ? null : draft.avatarUrl.trim(),
    status: draft.status,
    config: c,
  };
}

/**
 * Resposta de um "Salvar" que chegou enquanto a pessoa continuava digitando: se o rascunho
 * mudou desde o envio, ele é mantido (e segue sujo em relação à versão salva); senão, vira a
 * versão salva.
 */
export function rebaseDraft(sent: Draft, current: Draft, saved: Draft): Draft {
  return isDirty(current, sent) ? current : saved;
}

export function isDirty(draft: Draft, saved: Draft): boolean {
  return JSON.stringify(toPayload(draft)) !== JSON.stringify(toPayload(saved));
}

/** Mensagem de cada campo validado (a do Zod/API vem em inglês e genérica). */
const MESSAGES: Record<string, string> = {
  name: "Informe o nome.",
  avatarUrl: "Use um endereço http(s) válido.",
  status: "Status inválido.",
  "prompt.language": "Escolha o idioma.",
  "prompt.unknownAnswerMessage": "Escreva a mensagem para quando não souber responder.",
  "model.maxOutputTokens": "Entre 64 e 32.000.",
  "model.fallback.providerId": "Escolha o provedor de reserva.",
  "model.fallback.model": "Informe o modelo de reserva.",
  "safety.maxMessagesPerContactPerHour": "Use um número inteiro a partir de 1.",
  "safety.handoff.afterUnknownAnswers": "Entre 1 e 10.",
};

const LIST_PATHS = [
  "safety.forbiddenTopics",
  "safety.handoff.keywords",
  "tools.connectorToolIds",
  "knowledge.faqIds",
];

/** Caminho de um item de lista (`safety.forbiddenTopics.2`) → caminho da lista. */
function fieldOf(path: string): string {
  return path.replace(/(\.\d+)+$/, "");
}

export function messageFor(path: string): string {
  const field = fieldOf(path);
  if (MESSAGES[field]) return MESSAGES[field];
  if (LIST_PATHS.includes(field)) return "Remova os itens vazios.";
  return "Valor inválido.";
}

/** Issues `{ path, message }` (da API ou do Zod) → um erro por campo, em português. */
export function errorsFromIssues(
  issues: readonly { path: string; message?: unknown }[],
): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of issues) {
    const field = fieldOf(issue.path);
    out[field] ??= messageFor(issue.path);
  }
  return out;
}

const NAME_MAX = 100;
const AVATAR_MAX = 2000;

/** Endereço http(s) completo (com host). Usado na validação e para liberar a prévia da foto. */
export function isHttpUrl(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const { protocol, hostname } = new URL(raw);
  return (protocol === "http:" || protocol === "https:") && hostname !== "";
}

/** Mesmas regras do PUT, antes de enviar. Vazio = pode salvar. */
export function validateDraft(draft: Draft): FieldErrors {
  const payload = toPayload(draft);
  const errors: FieldErrors = {};
  if (payload.name === "" || payload.name.length > NAME_MAX) errors.name = messageFor("name");
  if (
    payload.avatarUrl !== null &&
    (payload.avatarUrl.length > AVATAR_MAX || !isHttpUrl(payload.avatarUrl))
  ) {
    errors.avatarUrl = messageFor("avatarUrl");
  }
  const parsed = AttendantConfigSchema.safeParse(payload.config);
  if (!parsed.success) {
    Object.assign(
      errors,
      errorsFromIssues(parsed.error.issues.map((i) => ({ path: i.path.map(String).join(".") }))),
    );
  }
  return errors;
}
