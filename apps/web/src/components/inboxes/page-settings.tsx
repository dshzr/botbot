"use client";

import { useEffect, useState } from "react";
import { FiCopy as Copy, FiExternalLink as ExternalLink } from "react-icons/fi";
import { FormField, Group } from "@/components/attendant-editor/shared";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { publicPageUrl } from "@/lib/inboxes";
import { type ChannelSettingsProps, copyText } from "./widget-settings";

/** Página pública: endereço, título, descrição e o link `<WEB_URL>/c/<slug>` (do slug salvo). */
export function PageSettings({
  savedSlug,
  form,
  update,
  errors,
  disabled,
}: ChannelSettingsProps & { savedSlug: string }) {
  // O painel roda no WEB_URL: a origem do navegador é o endereço público.
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const url = origin && savedSlug ? publicPageUrl(origin, savedSlug) : "";

  return (
    <>
      <Group label="Página pública">
        <FormField
          path="config.slug"
          label="Endereço"
          description="Letras minúsculas, números ou hífen (3 a 40)."
          error={errors["config.slug"]}
        >
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-body text-muted-foreground">/c/</span>
            <Input
              id="campo-config-slug"
              value={form.slug}
              maxLength={40}
              disabled={disabled}
              aria-invalid={errors["config.slug"] ? true : undefined}
              onChange={(e) =>
                update((f) => (f.slug = e.target.value.toLowerCase()), "config.slug")
              }
            />
          </div>
        </FormField>
        <FormField path="config.title" label="Título" error={errors["config.title"]}>
          <Input
            id="campo-config-title"
            value={form.title}
            maxLength={100}
            disabled={disabled}
            placeholder="Atendimento"
            onChange={(e) => update((f) => (f.title = e.target.value), "config.title")}
          />
        </FormField>
        <FormField
          path="config.description"
          label="Descrição"
          description="Texto curto embaixo do título."
          error={errors["config.description"]}
        >
          <Textarea
            id="campo-config-description"
            value={form.description}
            maxLength={500}
            disabled={disabled}
            onChange={(e) => update((f) => (f.description = e.target.value), "config.description")}
          />
        </FormField>
      </Group>

      <Group label="Link" footer="Mudou o endereço? O link muda depois de salvar.">
        {url ? (
          <div className="space-y-3">
            <p className="font-mono text-body break-all">{url}</p>
            <div className="flex flex-wrap gap-2">
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                <ExternalLink data-icon="inline-start" />
                Abrir página
              </a>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void copyText(url, "Link copiado")}
              >
                <Copy data-icon="inline-start" />
                Copiar link
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-body text-muted-foreground">Carregando o link…</p>
        )}
      </Group>
    </>
  );
}
