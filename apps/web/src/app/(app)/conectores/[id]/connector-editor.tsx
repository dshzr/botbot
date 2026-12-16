"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { FiTrash2 as Trash2 } from "react-icons/fi";
import { toast } from "sonner";
import { useUnsavedGuard } from "@/components/attendant-editor/use-unsaved-guard";
import { BackLink } from "@/components/back-link";
import { HttpForm } from "@/components/connectors/http-tool-form";
import { McpForm } from "@/components/connectors/mcp-form";
import { PageHeader } from "@/components/page-header";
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
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api";
import {
  type ConnectorDetail,
  type ConnectorKind,
  connectorFailure,
  type FieldErrors,
  type HttpConnectorForm,
  httpFormFromView,
  KIND_LABEL,
  type McpConnectorForm,
  mcpFormFromView,
  statusLabel,
  toHttpPayload,
  toMcpPayload,
  validateHttpForm,
  validateMcpForm,
} from "@/lib/connectors";

/**
 * Criar (`id = null`) ou editar um conector. Carrega no cliente para mostrar carregando/erro;
 * "Salvar" faz POST (criação) ou PATCH (lista completa de ferramentas). "Excluir" pede confirmação.
 */
export function ConnectorEditor({ id, newKind }: { id: string | null; newKind: ConnectorKind }) {
  const [detail, setDetail] = useState<ConnectorDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setError(null);
    try {
      setDetail(await apiFetch<ConnectorDetail>(`/api/connectors/${encodeURIComponent(id)}`));
    } catch (err) {
      setError(connectorFailure(err).message);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (id && error) {
    return (
      <>
        <BackLink href="/conectores" label="Conectores" />
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-(--radius-card) bg-card p-5 shadow-(--surface-shadow)"
        >
          <p className="text-body text-destructive">{error}</p>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            Tentar de novo
          </Button>
        </div>
      </>
    );
  }
  if (id && !detail) {
    return (
      <div role="status" aria-busy="true" aria-label="Carregando conector" className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full rounded-(--radius-card)" />
        <Skeleton className="h-64 w-full rounded-(--radius-card)" />
      </div>
    );
  }
  const kind = detail?.connector.kind ?? newKind;
  return kind === "http" ? (
    <HttpEditor key={detail?.connector.updatedAt ?? "novo"} detail={detail} />
  ) : (
    <McpEditor key={detail?.connector.updatedAt ?? "novo"} detail={detail} />
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Estado de um formulário (salvo × editado), erros e o "Salvar" (POST ou PATCH). */
function useConnectorForm<F>({
  detail,
  fromView,
  validate,
  payload,
}: {
  detail: ConnectorDetail | null;
  fromView: (d: ConnectorDetail | null) => F;
  validate: (form: F) => FieldErrors;
  payload: (form: F, saved: ConnectorDetail["connector"] | null) => unknown;
}) {
  const router = useRouter();
  const [current, setCurrent] = useState(detail);
  const [saved, setSaved] = useState(() => fromView(detail));
  const [form, setForm] = useState(() => fromView(detail));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const dirty = !same(form, saved);

  const update = useCallback((change: (f: F) => void, path?: string) => {
    setForm((prev) => {
      const next = structuredClone(prev);
      change(next);
      return next;
    });
    if (path) {
      setErrors((prev) => {
        if (!Object.keys(prev).some((k) => k === path || k.startsWith(`${path}.`))) return prev;
        const next = { ...prev };
        for (const k of Object.keys(next))
          if (k === path || k.startsWith(`${path}.`)) delete next[k];
        return next;
      });
    }
  }, []);

  async function save() {
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      toast.error("Confira os campos destacados.");
      return;
    }
    setSaving(true);
    try {
      const body = payload(form, current?.connector ?? null);
      if (!current) {
        const created = await apiFetch<ConnectorDetail>("/api/connectors", {
          method: "POST",
          body,
        });
        setSaved(form); // evita o aviso de "sair sem salvar" na troca de rota
        toast.success("Conector criado");
        router.replace(`/conectores/${created.connector.id}`);
        return;
      }
      const next = await apiFetch<ConnectorDetail>(`/api/connectors/${current.connector.id}`, {
        method: "PATCH",
        body,
      });
      setCurrent(next);
      const fresh = fromView(next);
      setSaved(fresh);
      setForm(fresh);
      toast.success("Alterações salvas");
    } catch (err) {
      const failure = connectorFailure(err);
      setErrors(failure.fields);
      toast.error(failure.message);
    } finally {
      setSaving(false);
    }
  }

  /** Depois de um Testar: o servidor gravou ok/erro no conector; só o selo e o último erro mudam. */
  const refreshStatus = useCallback(async () => {
    const id = current?.connector.id;
    if (!id) return;
    try {
      const next = await apiFetch<ConnectorDetail>(`/api/connectors/${id}`);
      setCurrent((prev) => (prev ? { ...prev, connector: next.connector } : prev));
    } catch {
      // Sem atualizar o selo; o resultado do teste já está na tela.
    }
  }, [current?.connector.id]);

  return {
    current,
    refreshStatus,
    form,
    errors,
    dirty,
    saving,
    update,
    save,
    discard: () => {
      setForm(saved);
      setErrors({});
    },
  };
}

function HttpEditor({ detail }: { detail: ConnectorDetail | null }) {
  const state = useConnectorForm<HttpConnectorForm>({
    detail,
    fromView: (d) => httpFormFromView(d?.connector ?? null, d?.tools ?? []),
    validate: validateHttpForm,
    payload: toHttpPayload,
  });
  return (
    <EditorShell state={state} kind="http">
      <HttpForm
        form={state.form}
        update={state.update}
        errors={state.errors}
        saved={state.current?.connector ?? null}
        dirty={state.dirty}
        onTested={state.refreshStatus}
      />
    </EditorShell>
  );
}

function McpEditor({ detail }: { detail: ConnectorDetail | null }) {
  const state = useConnectorForm<McpConnectorForm>({
    detail,
    fromView: (d) => mcpFormFromView(d?.connector ?? null, d?.tools ?? []),
    validate: validateMcpForm,
    payload: toMcpPayload,
  });
  const savedToolIds = Object.fromEntries((state.current?.tools ?? []).map((t) => [t.name, t.id]));
  return (
    <EditorShell state={state} kind="mcp">
      <McpForm
        form={state.form}
        update={state.update}
        errors={state.errors}
        saved={state.current?.connector ?? null}
        savedToolIds={savedToolIds}
        dirty={state.dirty}
        onTested={state.refreshStatus}
      />
    </EditorShell>
  );
}

function EditorShell({
  state,
  kind,
  children,
}: {
  state: {
    current: ConnectorDetail | null;
    dirty: boolean;
    saving: boolean;
    save: () => Promise<void>;
    discard: () => void;
  };
  kind: ConnectorKind;
  children: ReactNode;
}) {
  const router = useRouter();
  const { current, dirty, saving } = state;
  const guard = useUnsavedGuard(dirty);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const status = current ? statusLabel(current.connector.status) : null;

  async function remove() {
    if (!current) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/connectors/${current.connector.id}`, { method: "DELETE" });
      toast.success("Conector excluído");
      setConfirmDelete(false);
      router.replace("/conectores");
    } catch (err) {
      toast.error(connectorFailure(err).message);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <BackLink href="/conectores" label="Conectores" />
      <PageHeader
        title={current ? current.connector.name : `Nova ${KIND_LABEL[kind].toLowerCase()}`}
        subtitle={
          current ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              {KIND_LABEL[kind]}
              {status ? <Badge variant={status.variant}>{status.label}</Badge> : null}
            </span>
          ) : kind === "http" ? (
            "Uma chamada à sua API que o atendente pode fazer durante a conversa."
          ) : (
            "Ferramentas de um servidor MCP que o atendente pode usar."
          )
        }
        action={
          current ? (
            <Button
              variant="ghost"
              className="text-destructive hover:bg-destructive-soft"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 data-icon="inline-start" />
              Excluir
            </Button>
          ) : undefined
        }
      />
      {current?.connector.status === "error" && current.connector.lastError ? (
        <p
          role="status"
          className="mb-6 rounded-(--radius-row) bg-destructive-soft px-4 py-3 text-body text-destructive"
        >
          Último erro: {current.connector.lastError}
          <span className="mt-1 block text-footnote">
            Enquanto estiver com erro, o atendente não usa este conector nas conversas. Teste de
            novo ou salve uma alteração.
          </span>
        </p>
      ) : null}

      <div className="pb-28">{children}</div>

      <section
        aria-label="Salvar alterações"
        className="glass-strong fixed inset-x-4 bottom-24 z-30 mx-auto flex max-w-xl items-center gap-2 rounded-full p-1.5 pl-5 md:bottom-6 md:left-[calc(var(--sidebar-width)+1rem)]"
      >
        <p aria-live="polite" className="mr-auto min-w-0 truncate text-body">
          {dirty || !current ? (
            <span className="inline-flex items-center gap-2 font-semibold">
              <span className="size-2 shrink-0 rounded-full bg-atencao" aria-hidden="true" />
              {current ? "Alterações não salvas" : "Ainda não salvo"}
            </span>
          ) : (
            <span className="text-muted-foreground">Tudo salvo</span>
          )}
        </p>
        {dirty && current ? (
          <Button variant="ghost" size="sm" onClick={state.discard}>
            Descartar
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={(!dirty && Boolean(current)) || saving}
          onClick={() => void state.save()}
        >
          {saving ? "Salvando…" : current ? "Salvar" : "Criar"}
        </Button>
      </section>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir “{current?.connector.name}”?</DialogTitle>
            <DialogDescription>
              As ferramentas deste conector saem de todos os atendentes que as usam. Isso não pode
              ser desfeito.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button variant="destructive" disabled={deleting} onClick={() => void remove()}>
              {deleting ? "Excluindo…" : "Excluir conector"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={guard.pendingHref !== null} onOpenChange={(open) => !open && guard.stay()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sair sem salvar?</DialogTitle>
            <DialogDescription>
              As alterações deste conector ainda não foram salvas e serão perdidas.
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
