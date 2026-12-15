/** Quem o bot atende numa caixa WhatsApp (o mesmo conjunto de `WHATSAPP_AUDIENCES` do banco). */
export type Audience = "todos" | "fora_dos_contatos" | "lista";

export type AudienceInput = {
  /** Ausente = `todos`. */
  audience?: Audience | undefined;
  /** Números atendidos com `lista` (E.164; espaços, traços e parênteses são ignorados). */
  allowList?: readonly string[] | undefined;
  /** Números que o bot nunca atende, em qualquer modo. */
  blockList?: readonly string[] | undefined;
  /** Número do contato em E.164; `null` quando só se conhece o LID. */
  phone: string | null;
  /** O contato está salvo na agenda do celular conectado. */
  isSavedContact: boolean;
};

/** `+55 (11) 98888-7777` → `+5511988887777`; `null` se não for um número E.164 válido. */
export function normalizeE164(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/[\s().-]/g, "").replace(/^\+/, "");
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

const listHas = (list: readonly string[] | undefined, phone: string | null) =>
  phone !== null && (list ?? []).some((entry) => normalizeE164(entry) === phone);

/**
 * O bot pode responder a este contato? Bloqueados valem sempre e vêm antes de tudo (inclusive da
 * lista de permitidos). Quem não passa: a mensagem é gravada e a conversa fica com a equipe.
 */
export function audienceAllows(input: AudienceInput): boolean {
  const phone = normalizeE164(input.phone);
  if (listHas(input.blockList, phone)) return false;
  switch (input.audience ?? "todos") {
    case "fora_dos_contatos":
      return !input.isSavedContact;
    case "lista":
      return listHas(input.allowList, phone);
    default:
      return true;
  }
}
