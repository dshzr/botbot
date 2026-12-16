"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { FiArchive as Archive } from "react-icons/fi";
import { toast } from "sonner";
import { FormField, Group } from "@/components/attendant-editor/shared";
import { useUnsavedGuard } from "@/components/attendant-editor/use-unsaved-guard";
import { BackLink } from "@/components/back-link";
import { useRealtimeReconnect } from "@/components/realtime";
import { useTimeZone } from "@/components/time-zone";
import { Badge } from "@/components/ui/badge";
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
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import type { AttendantSummary } from "@/lib/attendants";
import {
  CHANNEL_LABEL,
  type FieldErrors,
  formFromInbox,
  type Inbox,
  type InboxForm,
  inboxFailure,
  toPatch,
  validateForm,
} from "@/lib/inboxes";
import { whatsappFailure } from "@/lib/whatsapp";
import { AudienceSettings } from "./audience-settings";
import { AttendantSelect, ModeSelect } from "./mode-select";
import { PageSettings } from "./page-settings";
import { ScheduleEditor } from "./schedule-editor";
import { WhatsappConnect } from "./whatsapp-connect";
import { WhatsappStatusBadge } from "./whatsapp-status";
import { WidgetSettings } from "./widget-settings";

const same = (a: InboxForm, b: InboxForm) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Página da caixa: modo, atendente, horário, mensagens, agrupamento, volta automática e a
 * config do canal, num único "Salvar" (PATCH com a `config` inteira). "Encerrar" pede confirmação.
 */
export function InboxDetail({
  initial,
  attendants,
}: {
  initial: Inbox;
  attendants: AttendantSummary[];
}) {
  const router = useRouter();
  const timeZone = useTimeZone();
  const [inbox, setInbox] = useState(initial);
  const [saved, setSaved] = useState(() => formFromInbox(initial));
  const [form, setForm] = useState(() => formFromInbox(initial));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [closing, setClosing] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const closed = inbox.status === "encerrada";
  const whatsapp = inbox.channel === "whatsapp_qr";
  const dirty = !same(form, saved);
  const guard = useUnsavedGuard(dirty && !closed);

  const update = useCallback((change: (f: InboxForm) => void, path?: string) => {
    setForm((prev) => {
      const next = structuredClone(prev);
      change(next);
      return next;
    });
    if (path) {
      setErrors((prev) => {
        if (!(path in prev)) return prev;
        const { [path]: _removed, ...rest } = prev;
        return rest;
      });
    }
  }, []);

  async function save() {
    const sent = form;
    const invalid = validateForm(sent, inbox.channel);
    setErrors(invalid);
    if (Object.keys(invalid).length > 0) {
      toast.error("Confira os campos destacados.");
      return;
    }
    setSaving(true);
    try {
      const updated = await apiFetch<Inbox>(`/api/inboxes/${inbox.id}`, {
        method: "PATCH",
        body: toPatch(sent, inbox.channel),
      });
      const next = formFromInbox(updated);
      setInbox(updated);
      setSaved(next);
      // O que foi digitado depois do envio continua no formulário.
      setForm((current) => (same(current, sent) ? next : current));
      toast.success("Caixa salva");
      router.refresh();
    } catch (err) {
      const failure = inboxFailure(err);
      setErrors(failure.fields);
      toast.error(
        Object.keys(failure.fields).length > 0 ? "Confira os campos destacados." : failure.message,
      );
    } finally {
      setSaving(false);
    }
  }

  // Status do WhatsApp muda fora desta tela: depois de uma queda do tempo real, relê a caixa.
  const reload = useCallback(async () => {
    try {
      setInbox(await apiFetch<Inbox>(`/api/inboxes/${initial.id}`));
    } catch {
      // Fica o que estava; o próximo evento ou recarga corrige.
    }
  }, [initial.id]);
  useRealtimeReconnect(() => {
    if (whatsapp) void reload();
  });

  /** WhatsApp: "Encerrar" = logout (apaga a sessão) + caixa encerrada, feito pelo servidor. */
  async function logoutInbox() {
    setClosing(true);
    try {
      await apiFetch(`/api/inboxes/${inbox.id}/whatsapp/logout`, { method: "POST" });
      setConfirmClose(false);
      toast.success("Caixa encerrada");
      await reload();
      router.refresh();
    } catch (err) {
      toast.error(whatsappFailure(err).message);
    } finally {
      setClosing(false);
    }
  }

  async function closeInbox() {
    if (whatsapp) return logoutInbox();
    setClosing(true);
    try {
      const result = await apiFetch<Inbox & { closedConversations: number }>(
        `/api/inboxes/${inbox.id}/close`,
        { method: "POST" },
      );
      setInbox(result);
      setConfirmClose(false);
      const n = result.closedConversations;
      toast.success(
        n === 0
          ? "Caixa encerrada"
          : `Caixa encerrada · ${n === 1 ? "1 conversa encerrada" : `${n} conversas encerradas`}`,
      );
      router.refresh();
    } catch (err) {
      toast.error(inboxFailure(err).message);
    } finally {
      setClosing(false);
    }
  }

  const disabled = closed;

  return (
    <>
      <BackLink href="/caixas-de-entrada" label="Caixas de Entrada" />
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="large-title truncate">{saved.name}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default">{CHANNEL_LABEL[inbox.channel]}</Badge>
            <Badge variant={closed ? "secondary" : "ok"}>{closed ? "Encerrada" : "Em uso"}</Badge>
            {whatsapp && !closed ? <WhatsappStatusBadge config={inbox.config} /> : null}
          </div>
        </div>
        {!closed ? (
          <Button
            variant="ghost"
            className="text-destructive hover:bg-destructive-soft"
            onClick={() => setConfirmClose(true)}
          >
            <Archive data-icon="inline-start" />
            Encerrar
          </Button>
        ) : null}
      </header>

      {closed ? (
        <p
          role="status"
          className="mb-6 rounded-(--radius-card) bg-secondary px-5 py-4 text-body text-muted-foreground"
        >
          Esta caixa foi encerrada: ela não recebe mais mensagens e as configurações ficam só para
          consulta.
        </p>
      ) : null}

      <div className="space-y-8 pb-24">
        {whatsapp ? <WhatsappConnect inbox={inbox} onInbox={setInbox} /> : null}
        <Group label="Geral">
          <FormField path="name" label="Nome" error={errors.name}>
            <Input
              id="campo-name"
              value={form.name}
              maxLength={100}
              disabled={disabled}
              aria-invalid={errors.name ? true : undefined}
              onChange={(e) => update((f) => (f.name = e.target.value), "name")}
            />
          </FormField>
          <div className="space-y-2">
            <p className="text-body font-medium">Modo</p>
            <fieldset disabled={disabled} className="contents">
              <ModeSelect
                value={form.mode}
                onValueChange={(mode) => update((f) => (f.mode = mode))}
              />
            </fieldset>
          </div>
          <FormField path="attendantId" label="Atendente" error={errors.attendantId}>
            <AttendantSelect
              id="campo-attendantId"
              mode={form.mode}
              value={form.attendantId}
              attendants={attendants}
              invalid={Boolean(errors.attendantId)}
              disabled={disabled}
              onValueChange={(id) => update((f) => (f.attendantId = id), "attendantId")}
            />
          </FormField>
        </Group>

        <Group
          label="Horário de atendimento"
          footer={
            form.mode === "bot"
              ? "No modo Atendente IA o atendente responde a qualquer hora; o horário vale para a mensagem de fora do horário quando a equipe assume."
              : form.mode === "bot_fora_do_horario"
                ? "No horário, a equipe responde; fora dele, o atendente."
                : "Fora do horário, quem escreve recebe a mensagem abaixo."
          }
        >
          <p className="text-footnote text-muted-foreground">
            Fuso: {timeZone} (o do workspace, em Configurações).
          </p>
          <ScheduleEditor
            value={form.schedule}
            errors={errors}
            disabled={disabled}
            onChange={(schedule) => {
              update((f) => (f.schedule = schedule));
              setErrors((prev) =>
                Object.fromEntries(Object.entries(prev).filter(([k]) => !k.startsWith("schedule"))),
              );
            }}
          />
          <FormField
            path="outOfHoursMessage"
            label="Mensagem de fora do horário"
            description="Enviada quando a equipe atende e está fora do horário, no máximo uma vez a cada 12 horas por conversa. Vazio = não envia."
            error={errors.outOfHoursMessage}
          >
            <Textarea
              id="campo-outOfHoursMessage"
              value={form.outOfHoursMessage}
              maxLength={1000}
              disabled={disabled}
              placeholder="Estamos fora do horário. Respondemos assim que voltarmos."
              onChange={(e) =>
                update((f) => (f.outOfHoursMessage = e.target.value), "outOfHoursMessage")
              }
            />
          </FormField>
        </Group>

        <Group label="Passagem para humano">
          <FormField
            path="handoffMessage"
            label="Mensagem de passagem para humano"
            description="O contato recebe quando o atendente chama a equipe."
            error={errors.handoffMessage}
          >
            <Textarea
              id="campo-handoffMessage"
              value={form.handoffMessage}
              maxLength={1000}
              disabled={disabled}
              onChange={(e) => update((f) => (f.handoffMessage = e.target.value), "handoffMessage")}
            />
          </FormField>
          <FormField
            path="autoReturnHours"
            label="Volta automática ao atendente (horas)"
            description="Depois desse tempo sem resposta da equipe, a conversa volta ao atendente. Vazio = desligada."
            error={errors.autoReturnHours}
          >
            <Input
              id="campo-autoReturnHours"
              inputMode="numeric"
              value={form.autoReturnHours}
              placeholder="Desligada"
              disabled={disabled}
              aria-invalid={errors.autoReturnHours ? true : undefined}
              className="max-w-40"
              onChange={(e) =>
                update((f) => (f.autoReturnHours = e.target.value), "autoReturnHours")
              }
            />
          </FormField>
        </Group>

        <Group label="Agrupamento">
          <FormField
            path="groupingWindowMs"
            label="Esperar antes de responder (segundos)"
            description="Mensagens seguidas dentro desse tempo viram uma resposta só. De 1 a 30."
            error={errors.groupingWindowMs}
          >
            <Input
              id="campo-groupingWindowMs"
              inputMode="numeric"
              value={form.groupingSeconds}
              disabled={disabled}
              aria-invalid={errors.groupingWindowMs ? true : undefined}
              className="max-w-40"
              onChange={(e) =>
                update((f) => (f.groupingSeconds = e.target.value), "groupingWindowMs")
              }
            />
          </FormField>
        </Group>

        {whatsapp ? (
          <AudienceSettings form={form} update={update} errors={errors} disabled={disabled} />
        ) : inbox.channel === "pagina_publica" ? (
          <PageSettings
            savedSlug={inbox.config.slug ?? ""}
            form={form}
            update={update}
            errors={errors}
            disabled={disabled}
          />
        ) : (
          <WidgetSettings
            inboxId={inbox.id}
            savedDomains={inbox.config.allowedDomains?.length ?? 0}
            form={form}
            update={update}
            errors={errors}
            disabled={disabled}
          />
        )}
      </div>

      {!closed ? (
        <section
          aria-label="Salvar alterações"
          className="glass-strong fixed inset-x-4 bottom-24 z-30 mx-auto flex max-w-xl items-center gap-2 rounded-full p-1.5 pl-5 md:bottom-6 md:left-[calc(var(--sidebar-width)+1rem)]"
        >
          <p aria-live="polite" className="mr-auto min-w-0 truncate text-body">
            {dirty ? (
              <span className="inline-flex items-center gap-2 font-semibold">
                <span className="size-2 shrink-0 rounded-full bg-atencao" aria-hidden="true" />
                Alterações não salvas
              </span>
            ) : (
              <span className="text-muted-foreground">Tudo salvo</span>
            )}
          </p>
          {dirty ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setForm(saved);
                setErrors({});
              }}
            >
              Descartar
            </Button>
          ) : null}
          <Button size="sm" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? "Salvando…" : "Salvar"}
          </Button>
        </section>
      ) : null}

      <Dialog open={confirmClose} onOpenChange={setConfirmClose}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Encerrar “{saved.name}”?</DialogTitle>
            <DialogDescription>
              {whatsapp
                ? "O número é desconectado e a sessão do WhatsApp apagada; a caixa para de receber mensagens e fica arquivada, só para consulta. Isso não pode ser desfeito."
                : "A caixa para de receber mensagens na hora e as conversas abertas nela são encerradas sem mensagem de despedida. Isso não pode ser desfeito."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button variant="destructive" disabled={closing} onClick={() => void closeInbox()}>
              {closing ? "Encerrando…" : "Encerrar caixa"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={guard.pendingHref !== null} onOpenChange={(open) => !open && guard.stay()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sair sem salvar?</DialogTitle>
            <DialogDescription>
              As alterações desta caixa ainda não foram salvas e serão perdidas.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={guard.stay}>
              Continuar editando
            </Button>
            <Button variant="destructive" onClick={guard.leave}>
              Sair sem salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
