"use client";

import { useModels } from "@/components/attendant-editor/model-picker";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { isSubscriptionKind, type Provider, providerOptionLabel } from "@/lib/providers";

export type ModelOverride = { providerId: string; model: string };

/** Escolha do provedor do teste: `""` = o modelo configurado no atendente. */
export type PickerValue = { providerId: string; model: string };

const ATTENDANT = "";

/**
 * Modelo só para o teste (nunca é salvo no atendente). O padrão é o modelo do atendente;
 * escolher um provedor mostra os modelos dele.
 */
export function PlaygroundModelPicker({
  providers,
  attendantModel,
  value,
  onChange,
  disabled,
}: {
  providers: Provider[];
  /** Modelo configurado no atendente (`null` = ainda sem modelo). */
  attendantModel: { providerName: string | null; model: string } | null;
  value: PickerValue;
  onChange: (value: PickerValue) => void;
  disabled?: boolean;
}) {
  const custom = value.providerId !== ATTENDANT;
  const { state } = useModels(custom ? value.providerId : null);
  const models = custom && state.status === "ok" ? state.models : [];
  const subscription = providers.some(
    (p) => p.id === value.providerId && isSubscriptionKind(p.kind),
  );
  const attendantLabel = attendantModel
    ? `Modelo do atendente (${attendantModel.model})`
    : "Modelo do atendente (nenhum)";

  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <NativeSelect
        size="sm"
        aria-label="Provedor do teste"
        className="w-auto min-w-0 flex-1 sm:max-w-64"
        value={value.providerId}
        disabled={disabled}
        onChange={(e) => onChange({ providerId: e.target.value, model: "" })}
      >
        <NativeSelectOption value={ATTENDANT}>{attendantLabel}</NativeSelectOption>
        {providers.map((p) => (
          <NativeSelectOption key={p.id} value={p.id}>
            {providerOptionLabel(p)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {custom && state.status === "error" ? (
        // A lista do provedor falhou: o ID do modelo pode ser digitado (como no editor).
        <Input
          aria-label="Modelo do teste"
          title={`Não deu para listar os modelos: ${state.message}`}
          placeholder="Digite o ID do modelo"
          className="h-8 w-auto min-w-0 flex-1 font-mono text-sm sm:max-w-64 md:text-sm"
          spellCheck={false}
          autoComplete="off"
          value={value.model}
          disabled={disabled}
          onChange={(e) => onChange({ providerId: value.providerId, model: e.target.value.trim() })}
        />
      ) : custom ? (
        <NativeSelect
          size="sm"
          aria-label="Modelo do teste"
          className="w-auto min-w-0 flex-1 sm:max-w-64"
          value={value.model}
          disabled={disabled || state.status !== "ok"}
          onChange={(e) => onChange({ providerId: value.providerId, model: e.target.value })}
        >
          <NativeSelectOption value="">
            {state.status === "loading" ? "Carregando modelos…" : "Escolha o modelo"}
          </NativeSelectOption>
          {models.map((m) => (
            <NativeSelectOption key={m.id} value={m.id}>
              {subscription ? `${m.label} · Assinatura` : m.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : null}
    </div>
  );
}

/** Override a mandar para a API: só com provedor e modelo escolhidos. */
export function overrideOf(value: PickerValue): ModelOverride | undefined {
  return value.providerId && value.model
    ? { providerId: value.providerId, model: value.model }
    : undefined;
}
