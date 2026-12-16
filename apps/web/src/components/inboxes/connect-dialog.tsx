"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FiChevronLeft as ChevronLeft } from "react-icons/fi";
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
import { apiFetch } from "@/lib/api";
import type { AttendantSummary } from "@/lib/attendants";
import {
  CHANNEL_LABEL,
  type FieldErrors,
  type Inbox,
  inboxFailure,
  SLUG_PATTERN,
} from "@/lib/inboxes";
import { ChannelPicker, type PickableChannel } from "./channel-picker";
import { AttendantSelect } from "./mode-select";

/**
 * "Conectar caixa de entrada": 1) escolha do canal; 2) nome, atendente e (página pública) o
 * endereço. Cria pelo POST e abre a página da caixa para o resto da configuração.
 */
export function ConnectDialog({
  open,
  onOpenChange,
  attendants,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  attendants: readonly AttendantSummary[];
}) {
  const router = useRouter();
  const [channel, setChannel] = useState<PickableChannel | null>(null);
  const [name, setName] = useState("");
  const [attendantId, setAttendantId] = useState("");
  const [slug, setSlug] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  function reset() {
    setChannel(null);
    setName("");
    setAttendantId(attendants[0]?.id ?? "");
    setSlug("");
    setErrors({});
    setGeneral(null);
    setSending(false);
  }

  function pick(next: PickableChannel) {
    setChannel(next);
    setAttendantId(attendants[0]?.id ?? "");
  }

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!channel) return;
    const next: FieldErrors = {};
    if (name.trim() === "") next.name = "Informe o nome.";
    if (channel === "pagina_publica" && !SLUG_PATTERN.test(slug.trim())) {
      next["config.slug"] = "Use de 3 a 40 letras minúsculas, números ou hífen.";
    }
    setErrors(next);
    setGeneral(null);
    if (Object.keys(next).length > 0) return;
    setSending(true);
    try {
      const created = await apiFetch<Inbox>("/api/inboxes", {
        method: "POST",
        body: {
          name: name.trim(),
          channel,
          mode: "bot",
          attendantId: attendantId || null,
          ...(channel === "pagina_publica" ? { config: { slug: slug.trim() } } : {}),
        },
      });
      router.push(`/caixas-de-entrada/${created.id}`);
    } catch (err) {
      const failure = inboxFailure(err);
      setErrors(failure.fields);
      setGeneral(Object.keys(failure.fields).length > 0 ? null : failure.message);
      setSending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Conectar caixa de entrada</DialogTitle>
          <DialogDescription>
            {channel === "whatsapp_qr"
              ? `${CHANNEL_LABEL[channel]}: dê um nome e escolha quem responde. Na página da caixa você conecta o número.`
              : channel
                ? `${CHANNEL_LABEL[channel]}: dê um nome e escolha quem responde. O resto você ajusta na página da caixa.`
                : "Escolha por onde as conversas vão chegar."}
          </DialogDescription>
        </DialogHeader>

        {!channel ? (
          <ChannelPicker onPick={pick} />
        ) : (
          <form onSubmit={create} autoComplete="off" className="space-y-5" noValidate>
            <Field data-invalid={errors.name ? true : undefined}>
              <FieldLabel htmlFor="nova-caixa-nome">Nome</FieldLabel>
              <Input
                id="nova-caixa-nome"
                value={name}
                maxLength={100}
                placeholder={
                  channel === "widget"
                    ? "Ex.: Site da loja"
                    : channel === "whatsapp_qr"
                      ? "Ex.: WhatsApp da loja"
                      : "Ex.: Atendimento"
                }
                aria-invalid={errors.name ? true : undefined}
                onChange={(e) => setName(e.target.value)}
              />
              {errors.name ? <FieldError>{errors.name}</FieldError> : null}
            </Field>

            <Field>
              <FieldLabel htmlFor="nova-caixa-atendente">Atendente</FieldLabel>
              <AttendantSelect
                id="nova-caixa-atendente"
                mode="bot"
                value={attendantId}
                onValueChange={setAttendantId}
                attendants={attendants}
              />
            </Field>

            {channel === "pagina_publica" ? (
              <Field data-invalid={errors["config.slug"] ? true : undefined}>
                <FieldLabel htmlFor="nova-caixa-slug">Endereço</FieldLabel>
                <div className="flex items-center gap-2">
                  <span className="shrink-0 text-body text-muted-foreground">/c/</span>
                  <Input
                    id="nova-caixa-slug"
                    value={slug}
                    maxLength={40}
                    placeholder="minha-loja"
                    aria-invalid={errors["config.slug"] ? true : undefined}
                    onChange={(e) => setSlug(e.target.value.toLowerCase())}
                  />
                </div>
                {errors["config.slug"] ? (
                  <FieldError>{errors["config.slug"]}</FieldError>
                ) : (
                  <FieldDescription>Letras minúsculas, números ou hífen.</FieldDescription>
                )}
              </Field>
            ) : null}

            {general ? (
              <p role="alert" className="text-body text-destructive">
                {general}
              </p>
            ) : null}

            <DialogFooter className="mt-6">
              <Button
                type="button"
                variant="ghost"
                className="sm:mr-auto"
                onClick={() => {
                  setChannel(null);
                  setErrors({});
                  setGeneral(null);
                }}
              >
                <ChevronLeft data-icon="inline-start" />
                Outro canal
              </Button>
              <DialogClose render={<Button type="button" variant="secondary" />}>
                Cancelar
              </DialogClose>
              <Button type="submit" disabled={sending}>
                {sending ? "Criando…" : "Criar caixa"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
