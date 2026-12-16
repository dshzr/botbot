"use client";

import { useEffect } from "react";
import { useModels } from "@/components/attendant-editor/model-picker";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { isSubscriptionKind, type Provider, providerOptionLabel } from "@/lib/providers";

export type CopilotModel = { providerId: string; model: string };

/**
 * Provedor e modelo do turno (P8-8): só os provedores utilizáveis, assinatura primeiro. Ao trocar
 * de provedor, o primeiro modelo da lista já fica escolhido; se a lista falhar, o ID é digitado.
 */
export function ProviderPicker({
  providers,
  value,
  onChange,
  disabled,
}: {
  providers: Provider[];
  value: CopilotModel;
  onChange: (value: CopilotModel) => void;
  disabled?: boolean;
}) {
  const { state } = useModels(value.providerId || null);
  const models = value.providerId && state.status === "ok" ? state.models : [];
  const subscription = providers.some(
    (p) => p.id === value.providerId && isSubscriptionKind(p.kind),
  );

  // Modelo vazio ou que não existe mais no provedor: usa o primeiro da lista.
  useEffect(() => {
    if (state.status !== "ok" || !value.providerId) return;
    if (state.models.some((m) => m.id === value.model)) return;
    const first = state.models[0]?.id ?? "";
    if (first !== value.model) onChange({ providerId: value.providerId, model: first });
  }, [state, value, onChange]);

  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <NativeSelect
        size="sm"
        aria-label="Provedor do Copiloto"
        className="w-auto min-w-0 flex-1 sm:max-w-60"
        value={value.providerId}
        disabled={disabled}
        onChange={(e) => onChange({ providerId: e.target.value, model: "" })}
      >
        {providers.map((p) => (
          <NativeSelectOption key={p.id} value={p.id}>
            {providerOptionLabel(p)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {value.providerId && state.status === "error" ? (
        <Input
          aria-label="Modelo do Copiloto"
          title={`Não deu para listar os modelos: ${state.message}`}
          placeholder="Digite o ID do modelo"
          className="h-8 w-auto min-w-0 flex-1 font-mono text-sm sm:max-w-60 md:text-sm"
          spellCheck={false}
          autoComplete="off"
          value={value.model}
          disabled={disabled}
          onChange={(e) => onChange({ providerId: value.providerId, model: e.target.value.trim() })}
        />
      ) : (
        <NativeSelect
          size="sm"
          aria-label="Modelo do Copiloto"
          className="w-auto min-w-0 flex-1 sm:max-w-60"
          value={value.model}
          disabled={disabled || state.status !== "ok"}
          onChange={(e) => onChange({ providerId: value.providerId, model: e.target.value })}
        >
          {state.status !== "ok" ? (
            <NativeSelectOption value="">Carregando modelos…</NativeSelectOption>
          ) : models.length === 0 ? (
            <NativeSelectOption value="">Nenhum modelo</NativeSelectOption>
          ) : null}
          {models.map((m) => (
            <NativeSelectOption key={m.id} value={m.id}>
              {subscription ? `${m.label} · Assinatura` : m.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
    </div>
  );
}
