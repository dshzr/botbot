"use client";

import { useCallback, useEffect, useState } from "react";
import { FiCopy as Copy, FiRotateCw as RotateCw } from "react-icons/fi";
import { toast } from "sonner";
import { FormField, Group, TagsInput } from "@/components/attendant-editor/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import {
  DEFAULT_COLOR,
  type FieldErrors,
  type InboxForm,
  type InboxSnippet,
  MAX_DOMAINS,
} from "@/lib/inboxes";

/** O que as seções de configuração do canal recebem da página da caixa. */
export type ChannelSettingsProps = {
  form: InboxForm;
  update: (change: (form: InboxForm) => void, path?: string) => void;
  errors: FieldErrors;
  disabled?: boolean;
};

export async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error("Não deu para copiar. Selecione o texto e copie.");
  }
}

/** Widget: aparência, domínios permitidos e o trecho de código para colar no site. */
export function WidgetSettings({
  inboxId,
  savedDomains,
  form,
  update,
  errors,
  disabled,
}: ChannelSettingsProps & { inboxId: string; savedDomains: number }) {
  const colorValid = /^#[0-9a-fA-F]{6}$/.test(form.color);
  return (
    <>
      <Group label="Widget">
        <FormField path="config.color" label="Cor" error={errors["config.color"]}>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label="Escolher cor"
              value={colorValid ? form.color : DEFAULT_COLOR}
              disabled={disabled}
              onChange={(e) => update((f) => (f.color = e.target.value), "config.color")}
              className="size-10 shrink-0 cursor-pointer rounded-xl border-0 bg-transparent p-0 disabled:cursor-not-allowed"
            />
            <Input
              id="campo-config-color"
              value={form.color}
              placeholder={DEFAULT_COLOR}
              maxLength={7}
              disabled={disabled}
              aria-invalid={errors["config.color"] ? true : undefined}
              onChange={(e) => update((f) => (f.color = e.target.value.trim()), "config.color")}
              className="max-w-40"
            />
          </div>
        </FormField>
        <div className="space-y-2">
          <p id="posicao-widget" className="text-body font-medium">
            Posição
          </p>
          <Segmented
            aria-labelledby="posicao-widget"
            value={form.position}
            onValueChange={(position) => !disabled && update((f) => (f.position = position))}
            options={[
              { value: "left", label: "Canto esquerdo" },
              { value: "right", label: "Canto direito" },
            ]}
          />
        </div>
        <FormField
          path="config.initialMessage"
          label="Mensagem inicial"
          description="Aparece quando a pessoa abre o widget."
          error={errors["config.initialMessage"]}
        >
          <Textarea
            id="campo-config-initialMessage"
            value={form.initialMessage}
            maxLength={500}
            disabled={disabled}
            placeholder="Olá! Como posso ajudar?"
            onChange={(e) =>
              update((f) => (f.initialMessage = e.target.value), "config.initialMessage")
            }
          />
        </FormField>
        <FormField
          path="config.allowedDomains"
          label="Domínios permitidos"
          description={`Só esses sites podem mostrar o widget (até ${MAX_DOMAINS}). Use só o domínio, como loja.com.br.`}
          error={errors["config.allowedDomains"]}
        >
          <TagsInput
            id="campo-config-allowedDomains"
            label="Domínios"
            values={form.allowedDomains}
            placeholder="loja.com.br"
            invalid={Boolean(errors["config.allowedDomains"])}
            disabled={disabled}
            onChange={(values) =>
              update((f) => (f.allowedDomains = values), "config.allowedDomains")
            }
          />
        </FormField>
      </Group>
      <SnippetCard inboxId={inboxId} hasDomains={savedDomains > 0} />
    </>
  );
}

function SnippetCard({ inboxId, hasDomains }: { inboxId: string; hasDomains: boolean }) {
  const [snippet, setSnippet] = useState<InboxSnippet | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setSnippet(await apiFetch<InboxSnippet>(`/api/inboxes/${inboxId}/snippet`));
    } catch {
      setFailed(true);
    }
  }, [inboxId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Group
      label="Trecho de código"
      footer={
        hasDomains
          ? "Cole antes de </body> nas páginas do site."
          : "Cadastre e salve ao menos um domínio: sem domínios, o widget não aparece em nenhum site."
      }
    >
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-body text-destructive">
          <span className="mr-auto">Não deu para carregar o trecho.</span>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RotateCw data-icon="inline-start" />
            Tentar de novo
          </Button>
        </div>
      ) : !snippet ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <section aria-label="Trecho de código" className="space-y-3">
          <pre className="overflow-x-auto rounded-xl bg-input p-3 font-mono text-footnote break-all whitespace-pre-wrap">
            {snippet.snippet}
          </pre>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void copyText(snippet.snippet, "Trecho copiado")}
          >
            <Copy data-icon="inline-start" />
            Copiar trecho
          </Button>
        </section>
      )}
    </Group>
  );
}
