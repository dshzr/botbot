"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import {
  previewQuickReply,
  type QuickReply,
  type QuickReplyErrors,
  type QuickReplyForm,
  quickReplyFailure,
  TEXT_MAX,
  TITLE_MAX,
  validateQuickReply,
} from "@/lib/quick-replies";

const EMPTY: QuickReplyForm = { shortcut: "", title: "", text: "" };

/**
 * Criar (`editing` null) ou editar uma resposta rápida. A API normaliza o atalho (tira a "/" e
 * passa para minúsculas); a prévia mostra o texto com o contato de exemplo.
 */
export function QuickReplyDialog({
  open,
  editing,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  editing: QuickReply | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (saved: QuickReply) => void;
}) {
  const [form, setForm] = useState<QuickReplyForm>(EMPTY);
  const [errors, setErrors] = useState<QuickReplyErrors>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(
      editing ? { shortcut: editing.shortcut, title: editing.title, text: editing.text } : EMPTY,
    );
    setErrors({});
    setGeneral(null);
    setSending(false);
  }, [open, editing]);

  const set = (patch: Partial<QuickReplyForm>) => setForm((prev) => ({ ...prev, ...patch }));

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    const next = validateQuickReply(form);
    setErrors(next);
    setGeneral(null);
    if (Object.keys(next).length > 0) return;
    setSending(true);
    try {
      const saved = await apiFetch<QuickReply>(
        editing ? `/api/quick-replies/${editing.id}` : "/api/quick-replies",
        { method: editing ? "PATCH" : "POST", body: form },
      );
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      const failure = quickReplyFailure(err);
      setErrors(failure.fields);
      setGeneral(Object.keys(failure.fields).length > 0 ? null : failure.message);
      setSending(false);
    }
  }

  const preview = form.text.trim() ? previewQuickReply(form.text) : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Editar resposta rápida" : "Nova resposta rápida"}</DialogTitle>
          <DialogDescription>
            Na conversa, digite “/” e o atalho para usar esta resposta.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} autoComplete="off" className="space-y-5" noValidate>
          <Field data-invalid={errors.shortcut ? true : undefined}>
            <FieldLabel htmlFor="resposta-atalho">Atalho</FieldLabel>
            <div className="flex items-center gap-1.5">
              <span aria-hidden="true" className="shrink-0 text-body text-muted-foreground">
                /
              </span>
              <Input
                id="resposta-atalho"
                value={form.shortcut}
                maxLength={41}
                placeholder="pix"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={errors.shortcut ? true : undefined}
                onChange={(e) => set({ shortcut: e.target.value })}
              />
            </div>
            {errors.shortcut ? (
              <FieldError>{errors.shortcut}</FieldError>
            ) : (
              <FieldDescription>
                Letras, números, _ ou -. Maiúsculas viram minúsculas.
              </FieldDescription>
            )}
          </Field>

          <Field data-invalid={errors.title ? true : undefined}>
            <FieldLabel htmlFor="resposta-titulo">Título</FieldLabel>
            <Input
              id="resposta-titulo"
              value={form.title}
              maxLength={TITLE_MAX}
              placeholder="Ex.: Pagamento"
              aria-invalid={errors.title ? true : undefined}
              onChange={(e) => set({ title: e.target.value })}
            />
            {errors.title ? <FieldError>{errors.title}</FieldError> : null}
          </Field>

          <Field data-invalid={errors.text ? true : undefined}>
            <FieldLabel htmlFor="resposta-texto">Texto</FieldLabel>
            <Textarea
              id="resposta-texto"
              value={form.text}
              maxLength={TEXT_MAX}
              rows={4}
              placeholder="Oi {{nome}}, aceitamos Pix."
              aria-invalid={errors.text ? true : undefined}
              onChange={(e) => set({ text: e.target.value })}
            />
            {errors.text ? (
              <FieldError>{errors.text}</FieldError>
            ) : (
              <FieldDescription>
                Use {"{{nome}}"} para o primeiro nome e {"{{nome_completo}}"} para o nome completo
                do contato.
              </FieldDescription>
            )}
          </Field>

          {preview ? (
            <section
              aria-label="Prévia"
              className="rounded-(--radius-card) bg-muted px-4 py-3 text-body"
            >
              <p className="mb-1 text-footnote text-muted-foreground">
                Prévia com o contato Maria Silva
              </p>
              <p className="whitespace-pre-wrap break-words">{preview}</p>
            </section>
          ) : null}

          {general ? (
            <p role="alert" className="text-body text-destructive">
              {general}
            </p>
          ) : null}

          <DialogFooter className="mt-6">
            <DialogClose render={<Button type="button" variant="secondary" />}>
              Cancelar
            </DialogClose>
            <Button type="submit" disabled={sending}>
              {sending ? "Salvando…" : editing ? "Salvar" : "Criar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
