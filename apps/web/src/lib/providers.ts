/** Formato público de um provedor (GET /api/providers): nunca traz a chave, só `••••1234`. */
export type Provider = {
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string | null;
  secretPreview: string | null;
  status: "unknown" | "ok" | "error";
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Tipos oferecidos no painel (`fake` existe só nos testes da API). */
export const PROVIDER_KINDS = [
  { kind: "openrouter", label: "OpenRouter", needsBaseUrl: false },
  { kind: "anthropic", label: "Anthropic", needsBaseUrl: false },
  { kind: "openai", label: "OpenAI", needsBaseUrl: false },
  { kind: "google", label: "Google", needsBaseUrl: false },
  { kind: "openai_compatible", label: "Compatível com OpenAI", needsBaseUrl: true },
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number]["kind"] | "fake";

export function kindLabel(kind: string): string {
  return PROVIDER_KINDS.find((k) => k.kind === kind)?.label ?? kind;
}
