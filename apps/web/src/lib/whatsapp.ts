import QRCode from "qrcode";
import { ApiError, errorMessage } from "./api";
import type { FieldErrors, Inbox, InboxConfig, WhatsappStatus } from "./inboxes";
import type { RealtimeEvent } from "./realtime";

/**
 * Caixa WhatsApp (Plano 5, Task 4): regras puras da tela de conexão (selo de status, telefone
 * em E.164, código de pareamento, QR em imagem, eventos do tempo real e erros em português).
 */

export const E164_PATTERN = /^\+[1-9]\d{9,14}$/;

const STATUS: Record<
  WhatsappStatus,
  { label: string; variant: "ok" | "atencao" | "secondary" | "destructive" }
> = {
  aguardando_leitura: { label: "Aguardando leitura", variant: "atencao" },
  conectado: { label: "Conectado", variant: "ok" },
  reconectando: { label: "Reconectando", variant: "atencao" },
  desconectado: { label: "Desconectado", variant: "secondary" },
  banido: { label: "Banido", variant: "destructive" },
};

export function statusBadge(status: WhatsappStatus) {
  return STATUS[status];
}

/** Status da conexão na config da caixa; sem status (ou desconhecido) = desconectado. */
export function whatsappStatus(config: InboxConfig): WhatsappStatus {
  const s = config.status;
  return s && s in STATUS ? s : "desconectado";
}

/** O que a pessoa digitou → `+<dígitos>` (sem espaço, parêntese ou hífen); vazio fica vazio. */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits === "" ? "" : `+${digits}`;
}

export function isE164(phone: string): boolean {
  return E164_PATTERN.test(phone);
}

/** `+5511988887777` → `+55 11 98888-7777`; números de fora do Brasil ficam como vieram. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const br = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(phone);
  return br ? `+55 ${br[1]} ${br[2]}-${br[3]}` : phone;
}

/** Código de 8 caracteres em dois blocos (`ABCD-1234`), do jeito que o WhatsApp pede. */
export function formatPairingCode(code: string): string {
  const clean = code.replace(/[^0-9a-z]/gi, "").toUpperCase();
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

/** Texto do QR → imagem SVG em data URL (gerada no navegador; o texto não sai daqui). */
export async function qrImageUrl(qr: string): Promise<string> {
  const svg = await QRCode.toString(qr, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export type WhatsappEvent =
  { kind: "qr"; qr: string } | { kind: "code"; code: string } | { kind: "inbox"; inbox: Inbox };

/** Evento do tempo real que interessa a esta caixa, ou `null`. */
export function matchWhatsappEvent(event: RealtimeEvent, inboxId: string): WhatsappEvent | null {
  const p = event.payload as Record<string, unknown>;
  if (event.type === "whatsapp.qr") {
    return p.inboxId === inboxId && typeof p.qr === "string" ? { kind: "qr", qr: p.qr } : null;
  }
  if (event.type === "whatsapp.pairing_code") {
    return p.inboxId === inboxId && typeof p.code === "string"
      ? { kind: "code", code: p.code }
      : null;
  }
  if (event.type === "inbox.updated") {
    const inbox = p.inbox as Partial<Inbox> | undefined;
    return inbox && inbox.id === inboxId && inbox.config && typeof inbox.status === "string"
      ? { kind: "inbox", inbox: inbox as Inbox }
      : null;
  }
  return null;
}

const PHONE_MESSAGE = "Use o número com DDI e DDD, como +55 11 98888-7777.";

/** Erro das ações de conexão (`connect`, `pair`, `disconnect`, `logout`). */
export function whatsappFailure(err: unknown): { fields: FieldErrors; message: string } {
  if (!(err instanceof ApiError)) return { fields: {}, message: errorMessage(err) };
  switch (err.code) {
    case "telefone_invalido":
      return { fields: { phone: PHONE_MESSAGE }, message: PHONE_MESSAGE };
    case "caixa_encerrada":
      return { fields: {}, message: "Esta caixa foi encerrada." };
    case "canal_errado":
      return { fields: {}, message: "Esta caixa não é de WhatsApp." };
    case "not_found":
      return { fields: {}, message: "Caixa não encontrada. Recarregue a página." };
  }
  return { fields: {}, message: errorMessage(err) };
}
