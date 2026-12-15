/**
 * Respostas rápidas do workspace (Plano 4, Task 9; API em `apps/api/src/routes/quick-replies.ts`).
 * A prévia usa o mesmo `renderQuickReply` do servidor, com um contato de exemplo.
 */
import { renderQuickReply } from "@botbot/core/quick-reply";
import { ApiError, errorMessage } from "./api";
import type { QuickReply } from "./conversations";

export type { QuickReply };

export type QuickReplyForm = { shortcut: string; title: string; text: string };
export type QuickReplyField = keyof QuickReplyForm;
export type QuickReplyErrors = Partial<Record<QuickReplyField, string>>;

export const SHORTCUT_PATTERN = /^[a-z0-9_-]{1,40}$/;
export const TITLE_MAX = 100;
export const TEXT_MAX = 4000;

/** Contato usado na prévia das variáveis (`{{nome}}` → "Maria"). */
export const EXAMPLE_CONTACT = { name: "Maria Silva" } as const;

/** O que a API grava: sem espaços nas pontas, sem a "/" do começo e em minúsculas. */
export function normalizeShortcut(value: string): string {
  return value.trim().replace(/^\//, "").toLowerCase();
}

export function previewQuickReply(text: string): string {
  return renderQuickReply(text, EXAMPLE_CONTACT);
}

export function sortByShortcut<T extends { shortcut: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => (a.shortcut < b.shortcut ? -1 : a.shortcut > b.shortcut ? 1 : 0));
}

const LIMIT_MESSAGES: Record<QuickReplyField, string> = {
  shortcut: "Use até 40 letras, números, _ ou -.",
  title: "Use até 100 caracteres.",
  text: "Use até 4.000 caracteres.",
};

/** Mesmas regras da API, para avisar antes de enviar. */
export function validateQuickReply(form: QuickReplyForm): QuickReplyErrors {
  const errors: QuickReplyErrors = {};
  const shortcut = normalizeShortcut(form.shortcut);
  if (shortcut === "") errors.shortcut = "Informe o atalho.";
  else if (!SHORTCUT_PATTERN.test(shortcut)) errors.shortcut = LIMIT_MESSAGES.shortcut;
  const title = form.title.trim();
  if (title === "") errors.title = "Informe o título.";
  else if (title.length > TITLE_MAX) errors.title = LIMIT_MESSAGES.title;
  const text = form.text.trim();
  if (text === "") errors.text = "Escreva o texto.";
  else if (text.length > TEXT_MAX) errors.text = LIMIT_MESSAGES.text;
  return errors;
}

const FIELDS: readonly QuickReplyField[] = ["shortcut", "title", "text"];

/** Erro da API em pt-BR: por campo (quando dá) e uma mensagem geral. */
export function quickReplyFailure(err: unknown): { fields: QuickReplyErrors; message: string } {
  if (!(err instanceof ApiError)) return { fields: {}, message: errorMessage(err) };
  switch (err.code) {
    case "atalho_em_uso":
      return {
        fields: { shortcut: "Esse atalho já está em uso" },
        message: "Esse atalho já está em uso",
      };
    case "not_found":
      return {
        fields: {},
        message: "Essa resposta rápida não existe mais. Recarregue a página.",
      };
    case "invalid_body": {
      const body = err.body as { issues?: { path?: unknown }[] } | undefined;
      const fields: QuickReplyErrors = {};
      for (const issue of body?.issues ?? []) {
        const field = FIELDS.find((f) => issue?.path === f);
        if (field && !fields[field]) fields[field] = LIMIT_MESSAGES[field];
      }
      return { fields, message: "Confira os campos destacados." };
    }
  }
  return { fields: {}, message: errorMessage(err) };
}
