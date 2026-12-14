"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FormField } from "@/components/attendant-editor/shared";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { apiFetch } from "@/lib/api";
import {
  DEFAULT_EMBEDDING_MODEL,
  type EmbeddingSettings,
  type EmbeddingStatus,
  embeddingErrorMessage,
  OLLAMA_TARGET,
} from "@/lib/embeddings";
import { isSubscriptionKind, kindLabel, type Provider } from "@/lib/providers";

const POLL_MS = 3000;

function Progress({
  status,
  retrying,
  onRetry,
}: {
  status: EmbeddingStatus;
  retrying: boolean;
  onRetry: () => void;
}) {
  const done = status.total === 0 ? 100 : Math.round((status.pronto / status.total) * 100);
  return (
    <section aria-label="Reindexação" className="space-y-2">
      <h3 className="section-label">Reindexação</h3>
      <div className="space-y-3 rounded-(--radius-card) bg-card p-5 shadow-(--surface-shadow)">
        <div
          role="progressbar"
          aria-label="Progresso da reindexação"
          aria-valuenow={done}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-2 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full bg-primary transition-all" style={{ width: `${done}%` }} />
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-footnote">
          <div className="flex gap-1">
            <dt className="text-muted-foreground">Pronto</dt>
            <dd className="font-medium tabular-nums">{status.pronto}</dd>
          </div>
          <div className="flex gap-1">
            <dt className="text-muted-foreground">Pendente</dt>
            <dd className="font-medium tabular-nums">{status.pendente}</dd>
          </div>
          <div className="flex gap-1">
            <dt className="text-muted-foreground">Erro</dt>
            <dd className="font-medium tabular-nums">{status.erro}</dd>
          </div>
        </dl>
        <p className="text-footnote text-muted-foreground" aria-live="polite">
          {status.total === 0
            ? "Nada para indexar ainda."
            : status.pendente > 0
              ? "Reindexando…"
              : status.erro > 0
                ? "Terminou, mas alguns itens deram erro. Veja o motivo em cada FAQ."
                : "Tudo pronto."}
        </p>
        {status.erro > 0 ? (
          <Button type="button" variant="outline" disabled={retrying} onClick={onRetry}>
            {retrying ? "Enviando…" : "Tentar de novo"}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/** Configurações → Embeddings: onde os textos viram vetores (sempre 1024 dimensões). */
export function EmbeddingsView({
  initial,
  providers,
}: {
  initial: EmbeddingSettings;
  providers: Provider[];
}) {
  const [target, setTarget] = useState(initial.target);
  const [model, setModel] = useState(initial.model);
  const [status, setStatus] = useState(initial.status);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Depois de salvar com reindexação ou de "Tentar de novo", acompanha mesmo que a primeira
  // leitura ainda não mostre pendente (o job pode demorar a começar).
  const [watching, setWatching] = useState(false);
  const pending = status.pendente > 0;

  // Enquanto houver pendente (erro não conta), consulta de novo; para quando zera e ao sair da página.
  useEffect(() => {
    if (!pending && !watching) return;
    let alive = true;
    const timer = setInterval(() => {
      apiFetch<EmbeddingSettings>("/api/workspace/embedding")
        .then((s) => {
          if (!alive) return;
          setStatus(s.status);
          if (s.status.pendente === 0) setWatching(false);
        })
        .catch(() => {});
    }, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [pending, watching]);

  async function retry() {
    setRetrying(true);
    try {
      await apiFetch("/api/workspace/embedding/retry", { method: "POST" });
      setStatus((await apiFetch<EmbeddingSettings>("/api/workspace/embedding")).status);
      setWatching(true);
    } catch (err) {
      toast.error(embeddingErrorMessage(err));
    } finally {
      setRetrying(false);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const saved = await apiFetch<{ reindexing?: boolean }>("/api/workspace/embedding", {
        method: "PUT",
        body: { providerId: target === OLLAMA_TARGET ? null : target, model: model.trim() },
      });
      const fresh = await apiFetch<EmbeddingSettings>("/api/workspace/embedding");
      setStatus(fresh.status);
      if (saved?.reindexing) setWatching(true);
      toast.success("Embeddings salvos.");
    } catch (err) {
      setError(embeddingErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Embeddings"
        subtitle="Como o FAQ é indexado para a busca. Trocar o modelo reindexa tudo."
      />
      <div className="space-y-8">
        <form onSubmit={save} className="space-y-2">
          <h3 className="section-label">Modelo</h3>
          <div className="space-y-5 rounded-(--radius-card) bg-card p-5 shadow-(--surface-shadow)">
            <FormField
              path="embedding.target"
              label="Onde gerar"
              description="Ollama local é o padrão e não precisa de chave."
            >
              <NativeSelect
                id="campo-embedding-target"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                <NativeSelectOption value={OLLAMA_TARGET}>Ollama local (padrão)</NativeSelectOption>
                {providers
                  .filter((p) => !isSubscriptionKind(p.kind))
                  .map((p) => (
                    <NativeSelectOption key={p.id} value={p.id}>
                      {p.name} ({kindLabel(p.kind)})
                    </NativeSelectOption>
                  ))}
              </NativeSelect>
            </FormField>
            <FormField
              path="embedding.model"
              label="Modelo"
              description={`Precisa devolver 1024 números (ex.: ${DEFAULT_EMBEDDING_MODEL}).`}
            >
              <Input
                id="campo-embedding-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={DEFAULT_EMBEDDING_MODEL}
              />
            </FormField>
            {error ? (
              <p role="alert" className="text-footnote text-destructive">
                {error}
              </p>
            ) : null}
            <Button type="submit" disabled={saving || model.trim() === ""}>
              {saving ? "Testando…" : "Salvar"}
            </Button>
          </div>
          <p className="px-5 text-footnote text-muted-foreground">
            Ao salvar, o Botbot testa o modelo antes de trocar.
          </p>
        </form>
        <Progress status={status} retrying={retrying} onRetry={() => void retry()} />
      </div>
    </>
  );
}
