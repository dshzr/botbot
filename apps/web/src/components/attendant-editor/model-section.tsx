"use client";

import Link from "next/link";
import { FiLifeBuoy as LifeBuoy } from "react-icons/fi";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Segmented } from "@/components/ui/segmented";
import { isSubscriptionKind, type Provider, providerOptionLabel } from "@/lib/providers";
import { ModelPicker } from "./model-picker";
import {
  FormField,
  fieldId,
  Group,
  ListGroup,
  SectionHeader,
  type SectionProps,
  ToggleRow,
} from "./shared";

const EFFORTS = [
  { value: "padrao", label: "Padrão" },
  { value: "low", label: "Baixo" },
  { value: "medium", label: "Médio" },
  { value: "high", label: "Alto" },
] as const;

type EffortChoice = (typeof EFFORTS)[number]["value"];

function isSubscription(providers: Provider[], providerId: string | null): boolean {
  const p = providers.find((x) => x.id === providerId);
  return p ? isSubscriptionKind(p.kind) : false;
}

function ProviderSelect({
  id,
  providers,
  value,
  onChange,
  invalid,
}: {
  id: string;
  providers: Provider[];
  value: string;
  onChange: (providerId: string) => void;
  invalid?: boolean;
}) {
  const known = providers.some((p) => p.id === value);
  return (
    <NativeSelect
      id={id}
      value={value}
      aria-invalid={invalid ? true : undefined}
      onChange={(e) => onChange(e.target.value)}
    >
      <NativeSelectOption value="">Escolha um provedor</NativeSelectOption>
      {providers.map((p) => (
        <NativeSelectOption key={p.id} value={p.id}>
          {providerOptionLabel(p)}
        </NativeSelectOption>
      ))}
      {value && !known ? (
        <NativeSelectOption value={value}>Provedor removido</NativeSelectOption>
      ) : null}
    </NativeSelect>
  );
}

/** Modelo: provedor e modelo (com busca), raciocínio, limite da resposta e reserva opcional. */
export function ModelSection({
  draft,
  update,
  errors,
  providers,
}: SectionProps & { providers: Provider[] }) {
  const { model } = draft.config;
  const fallback = model.fallback;

  return (
    <>
      <SectionHeader title="Modelo">
        Qual IA responde por este atendente e quanto ela pode escrever.
      </SectionHeader>
      <div className="space-y-8">
        <Group label="Modelo principal">
          {providers.length === 0 ? (
            <p className="rounded-(--radius-row) bg-info-soft p-4 text-body">
              Nenhum provedor cadastrado.{" "}
              <Link href="/configuracoes/provedores" className="font-semibold text-primary">
                Cadastre a chave de um provedor
              </Link>{" "}
              para escolher o modelo.
            </p>
          ) : null}
          <FormField path="model.providerId" label="Provedor" error={errors["model.providerId"]}>
            <ProviderSelect
              id={fieldId("model.providerId")}
              providers={providers}
              value={model.providerId ?? ""}
              onChange={(providerId) =>
                update((d) => {
                  if (d.config.model.providerId !== providerId) d.config.model.model = null;
                  d.config.model.providerId = providerId || null;
                }, "model.providerId")
              }
            />
          </FormField>
          <ModelPicker
            key={model.providerId ?? "nenhum"}
            idPrefix={fieldId("model.model")}
            label="modelo"
            providerId={model.providerId}
            subscription={isSubscription(providers, model.providerId)}
            value={model.model ?? ""}
            error={errors["model.model"]}
            onChange={(id) =>
              update((d) => {
                d.config.model.model = id;
              }, "model.model")
            }
          />
        </Group>

        <Group label="Resposta">
          <div className="space-y-2">
            <span id="rotulo-raciocinio" className="block text-body font-medium">
              Raciocínio
            </span>
            <Segmented<EffortChoice>
              aria-labelledby="rotulo-raciocinio"
              className="flex w-full sm:w-auto"
              value={model.effort ?? "padrao"}
              onValueChange={(v) =>
                update((d) => {
                  d.config.model.effort = v === "padrao" ? null : v;
                })
              }
              options={EFFORTS}
            />
            <p className="text-sm text-muted-foreground">
              Só vale para modelos que pensam antes de responder. Mais raciocínio, mais demora e
              custo.
            </p>
          </div>
          <FormField
            path="model.maxOutputTokens"
            label="Limite da resposta (tokens)"
            description="De 64 a 32.000. Cerca de 750 palavras a cada 1.000 tokens."
            error={errors["model.maxOutputTokens"]}
          >
            <Input
              id={fieldId("model.maxOutputTokens")}
              type="number"
              inputMode="numeric"
              min={64}
              max={32000}
              step={1}
              className="sm:max-w-40"
              value={Number.isNaN(model.maxOutputTokens) ? "" : model.maxOutputTokens}
              aria-invalid={errors["model.maxOutputTokens"] ? true : undefined}
              onChange={(e) => {
                const v = e.target.valueAsNumber;
                update((d) => {
                  d.config.model.maxOutputTokens = v;
                }, "model.maxOutputTokens");
              }}
            />
          </FormField>
        </Group>

        <div className="space-y-3">
          <ListGroup label="Reserva">
            <ToggleRow
              id={fieldId("model.fallback")}
              icon={<LifeBuoy />}
              title="Usar modelo de reserva"
              description="Se o principal falhar (erro, tempo esgotado, chave inválida), o atendente tenta este."
              checked={fallback !== null}
              onCheckedChange={(on) =>
                update((d) => {
                  d.config.model.fallback = on
                    ? { providerId: d.config.model.providerId ?? providers[0]?.id ?? "", model: "" }
                    : null;
                }, "model.fallback")
              }
            />
          </ListGroup>
          {fallback ? (
            <Group>
              <FormField
                path="model.fallback.providerId"
                label="Provedor de reserva"
                error={errors["model.fallback.providerId"]}
              >
                <ProviderSelect
                  id={fieldId("model.fallback.providerId")}
                  providers={providers}
                  value={fallback.providerId}
                  invalid={Boolean(errors["model.fallback.providerId"])}
                  onChange={(providerId) =>
                    update((d) => {
                      if (!d.config.model.fallback) return;
                      if (d.config.model.fallback.providerId !== providerId) {
                        d.config.model.fallback.model = "";
                      }
                      d.config.model.fallback.providerId = providerId;
                    }, "model.fallback.providerId")
                  }
                />
              </FormField>
              <ModelPicker
                key={fallback.providerId || "nenhum"}
                idPrefix={fieldId("model.fallback.model")}
                label="modelo de reserva"
                providerId={fallback.providerId || null}
                subscription={isSubscription(providers, fallback.providerId)}
                value={fallback.model}
                error={errors["model.fallback.model"]}
                onChange={(id) =>
                  update((d) => {
                    if (d.config.model.fallback) d.config.model.fallback.model = id;
                  }, "model.fallback.model")
                }
              />
            </Group>
          ) : null}
        </div>
      </div>
    </>
  );
}
