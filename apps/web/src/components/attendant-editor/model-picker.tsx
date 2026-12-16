"use client";

import { cn } from "cn";
import { useEffect, useState } from "react";
import {
  FiCheck as Check,
  FiEye as Eye,
  FiRefreshCw as RefreshCw,
  FiSearch as Search,
  FiAlertTriangle as TriangleAlert,
  FiTool as Wrench,
} from "react-icons/fi";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, apiFetch, errorMessage } from "@/lib/api";
import { formatContext, formatPrice, type ModelInfo } from "@/lib/attendants";

type ModelsState =
  | { status: "loading" }
  | { status: "ok"; models: ModelInfo[] }
  | { status: "error"; message: string };

// Lista por provedor, guardada enquanto a página está aberta (trocar de seção não refaz a busca).
const cache = new Map<string, ModelInfo[]>();

const MAX_VISIBLE = 60;

function providerErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.code === "provider_error") {
    const body = err.body as { message?: unknown } | undefined;
    return typeof body?.message === "string" && body.message
      ? body.message
      : "O provedor recusou o pedido.";
  }
  return errorMessage(err);
}

/** Modelos de um provedor (GET /api/providers/:id/models), com "atualizar" (refresh=1). */
export function useModels(providerId: string | null) {
  const [state, setState] = useState<ModelsState>({ status: "loading" });
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!providerId) return;
    const cached = reload === 0 ? cache.get(providerId) : undefined;
    if (cached) {
      setState({ status: "ok", models: cached });
      return;
    }
    let alive = true;
    setState({ status: "loading" });
    const qs = reload > 0 ? "?refresh=1" : "";
    apiFetch<{ models: ModelInfo[] }>(`/api/providers/${providerId}/models${qs}`)
      .then(({ models }) => {
        cache.set(providerId, models);
        if (alive) setState({ status: "ok", models });
      })
      .catch((err: unknown) => {
        if (alive) setState({ status: "error", message: providerErrorMessage(err) });
      });
    return () => {
      alive = false;
    };
  }, [providerId, reload]);

  return { state, refresh: () => setReload((n) => n + 1) };
}

function ModelFacts({ model }: { model: ModelInfo }) {
  const context = formatContext(model.contextTokens);
  const price = formatPrice(model);
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-footnote text-muted-foreground">
      {context ? <span>{context}</span> : null}
      {model.vision ? (
        <span className="inline-flex items-center gap-1">
          <Eye className="size-3.5" aria-hidden="true" />
          Visão
        </span>
      ) : null}
      {model.tools ? (
        <span className="inline-flex items-center gap-1">
          <Wrench className="size-3.5" aria-hidden="true" />
          Ferramentas
        </span>
      ) : null}
      {price ? <span>{price}</span> : null}
    </span>
  );
}

/**
 * Escolha do modelo de um provedor: busca, lista com contexto/visão/preço e o ID digitável
 * (vale também quando a lista falha ou o modelo não aparece nela).
 */
export function ModelPicker({
  providerId,
  value,
  onChange,
  idPrefix,
  label,
  error,
  subscription = false,
}: {
  providerId: string | null;
  value: string;
  onChange: (model: string) => void;
  /** Prefixo dos ids dos campos (o modelo principal e o de reserva convivem na página). */
  idPrefix: string;
  /** "modelo" ou "modelo de reserva": compõe os rótulos. */
  label: string;
  error?: string;
  /** Provedor é uma assinatura (Claude/ChatGPT): cada modelo leva o selo "Assinatura". */
  subscription?: boolean;
}) {
  const { state, refresh } = useModels(providerId);
  const [query, setQuery] = useState("");

  if (!providerId) {
    return (
      <p className="text-body text-muted-foreground">Escolha um provedor para ver os modelos.</p>
    );
  }

  const term = query.trim().toLocaleLowerCase("pt-BR");
  const models = state.status === "ok" ? state.models : [];
  const filtered = term
    ? models.filter(
        (m) =>
          m.label.toLocaleLowerCase("pt-BR").includes(term) || m.id.toLowerCase().includes(term),
      )
    : models;
  const visible = filtered.slice(0, MAX_VISIBLE);
  const current = models.find((m) => m.id === value);
  const listId = `${idPrefix}-lista`;
  const cap = label.charAt(0).toLocaleUpperCase("pt-BR") + label.slice(1);

  return (
    <div className="space-y-3">
      {state.status === "error" ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-(--radius-row) bg-atencao-soft p-4 text-body"
        >
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-atencao" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold">Não deu para carregar os modelos deste provedor.</p>
            <p className="break-words text-muted-foreground">{state.message}</p>
            <p className="text-muted-foreground">Você ainda pode digitar o ID do modelo abaixo.</p>
          </div>
          <Button variant="ghost" size="sm" onClick={refresh}>
            Tentar de novo
          </Button>
        </div>
      ) : (
        <>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label={`Buscar ${label}`}
                aria-controls={listId}
                placeholder={
                  state.status === "ok"
                    ? `Buscar entre ${models.length} ${models.length === 1 ? "modelo" : "modelos"}`
                    : "Carregando modelos…"
                }
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="pl-9"
              />
            </div>
            <Button
              variant="secondary"
              size="icon"
              aria-label="Atualizar lista de modelos"
              title="Atualizar lista de modelos"
              disabled={state.status === "loading"}
              onClick={refresh}
            >
              <RefreshCw className={cn(state.status === "loading" && "animate-spin")} />
            </Button>
          </div>

          {state.status === "loading" ? (
            <div className="space-y-2" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-16 animate-pulse rounded-(--radius-row) bg-muted/60" />
              ))}
            </div>
          ) : (
            <div
              id={listId}
              role="radiogroup"
              aria-label={cap}
              className="max-h-80 space-y-1.5 overflow-y-auto rounded-(--radius-row) bg-muted/40 p-1.5"
            >
              {visible.length === 0 ? (
                <p className="px-3 py-4 text-center text-body text-muted-foreground">
                  {models.length === 0
                    ? "O provedor não devolveu modelos."
                    : "Nenhum modelo com esse nome."}
                </p>
              ) : (
                visible.map((m) => {
                  const active = m.id === value;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: opção de lista com role radio.
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => onChange(m.id)}
                      className={cn(
                        "flex w-full items-start gap-3 rounded-[14px] px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-4 focus-visible:ring-ring/30",
                        active
                          ? "bg-card shadow-(--surface-shadow) ring-2 ring-primary"
                          : "hover:bg-card/70",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-body font-semibold">{m.label}</span>
                          {subscription ? (
                            <Badge variant="secondary" className="shrink-0">
                              Assinatura
                            </Badge>
                          ) : null}
                        </span>
                        <span className="block truncate font-mono text-xs text-muted-foreground">
                          {m.id}
                        </span>
                        <ModelFacts model={m} />
                      </span>
                      {active ? (
                        <Check className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={2.6} />
                      ) : null}
                    </button>
                  );
                })
              )}
              {filtered.length > visible.length ? (
                <p className="px-3 py-2 text-center text-footnote text-muted-foreground">
                  Mostrando {visible.length} de {filtered.length}. Refine a busca.
                </p>
              ) : null}
            </div>
          )}
        </>
      )}

      <div className="space-y-1.5">
        <label htmlFor={`${idPrefix}-id`} className="block text-body font-medium">
          ID do {label}
        </label>
        <Input
          id={`${idPrefix}-id`}
          value={value}
          spellCheck={false}
          autoComplete="off"
          placeholder="ex.: openai/gpt-5-mini"
          className="font-mono"
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : value && state.status === "ok" && !current ? (
          <p className="text-sm text-muted-foreground">Esse ID não está na lista do provedor.</p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Escolha na lista ou digite o ID exato do provedor.
          </p>
        )}
      </div>
    </div>
  );
}
