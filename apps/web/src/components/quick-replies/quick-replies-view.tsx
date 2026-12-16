"use client";

import { useEffect, useRef, useState } from "react";
import {
  FiMessageSquare as MessageSquareText,
  FiEdit2 as Pencil,
  FiPlus as Plus,
  FiRotateCw as RotateCw,
  FiTrash2 as Trash2,
} from "react-icons/fi";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api";
import { previewQuickReply, type QuickReply, sortByShortcut } from "@/lib/quick-replies";
import { cn } from "@/lib/utils";
import { EmptyState } from "../empty-state";
import { DeleteQuickReplyDialog } from "./delete-quick-reply-dialog";
import { QuickReplyDialog } from "./quick-reply-dialog";

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; items: QuickReply[] };

/**
 * Tela Modelos: aba "Respostas rápidas" (CRUD) e aba "Templates de WhatsApp", desabilitada até o
 * WhatsApp oficial existir. A lista é atualizada no lugar, sem recarregar a página.
 */
export function QuickRepliesView() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<QuickReply | null>(null);
  const [deleting, setDeleting] = useState<QuickReply | null>(null);
  const request = useRef(0);

  async function fetchList() {
    const id = ++request.current;
    setLoad({ state: "loading" });
    try {
      const rows = await apiFetch<QuickReply[]>("/api/quick-replies");
      if (id === request.current) setLoad({ state: "ready", items: sortByShortcut(rows) });
    } catch {
      if (id === request.current) setLoad({ state: "error" });
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: carrega uma vez, ao abrir a tela.
  useEffect(() => {
    void fetchList();
  }, []);

  const items = load.state === "ready" ? load.items : [];

  function openNew() {
    setEditing(null);
    setDialogOpen(true);
  }

  function saved(row: QuickReply) {
    setLoad((prev) =>
      prev.state === "ready"
        ? {
            state: "ready",
            items: sortByShortcut([...prev.items.filter((q) => q.id !== row.id), row]),
          }
        : { state: "ready", items: [row] },
    );
  }

  function removed(id: string) {
    setLoad((prev) =>
      prev.state === "ready"
        ? { state: "ready", items: prev.items.filter((q) => q.id !== id) }
        : prev,
    );
  }

  const newButton = (
    <Button onClick={openNew}>
      <Plus data-icon="inline-start" />
      Nova resposta rápida
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Modelos"
        subtitle="Textos prontos para responder mais rápido nas conversas."
        action={load.state === "ready" && items.length > 0 ? newButton : undefined}
      />

      <div
        role="tablist"
        aria-label="Tipo de modelo"
        className="mb-6 flex flex-wrap gap-2 border-b border-border pb-px"
      >
        <button
          type="button"
          role="tab"
          aria-selected="true"
          className="-mb-px border-b-2 border-primary px-1 pb-2 text-body font-semibold text-foreground"
        >
          Respostas rápidas
        </button>
        <button
          type="button"
          role="tab"
          aria-selected="false"
          disabled
          className="-mb-px flex flex-col items-start border-b-2 border-transparent px-1 pb-2 text-left text-body text-muted-foreground disabled:cursor-not-allowed sm:flex-row sm:items-baseline sm:gap-2"
        >
          Templates de WhatsApp
          <span className="text-footnote">Disponível com o WhatsApp oficial</span>
        </button>
      </div>

      <div role="tabpanel" aria-label="Respostas rápidas">
        {load.state === "loading" ? (
          <div
            role="status"
            aria-busy="true"
            aria-label="Carregando respostas rápidas"
            className="space-y-3"
          >
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-20 w-full rounded-(--radius-card)" />
            ))}
          </div>
        ) : load.state === "error" ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-(--radius-card) bg-destructive-soft px-5 py-4 text-body text-destructive-strong"
          >
            <span className="mr-auto">Não deu para carregar as respostas rápidas.</span>
            <Button variant="secondary" size="sm" onClick={() => void fetchList()}>
              <RotateCw data-icon="inline-start" />
              Tentar de novo
            </Button>
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={MessageSquareText}
            title="Nenhuma resposta rápida ainda"
            action={newButton}
          >
            Crie textos prontos, como a forma de pagamento ou o horário da loja, e use na conversa
            digitando “/” e o atalho.
          </EmptyState>
        ) : (
          <ul
            aria-label="Respostas rápidas"
            className="divide-y divide-border overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow)"
          >
            {items.map((q) => (
              <li key={q.id} className="flex items-start gap-3 px-5 py-4">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <code className="font-mono text-body font-semibold text-primary">
                      /{q.shortcut}
                    </code>
                    <span className="truncate font-medium">{q.title}</span>
                  </p>
                  <p
                    className={cn(
                      "mt-1 line-clamp-2 text-footnote whitespace-pre-wrap break-words text-muted-foreground",
                    )}
                  >
                    {previewQuickReply(q.text)}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Editar /${q.shortcut}`}
                    title="Editar"
                    onClick={() => {
                      setEditing(q);
                      setDialogOpen(true);
                    }}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Excluir /${q.shortcut}`}
                    title="Excluir"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setDeleting(q)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <QuickReplyDialog
        open={dialogOpen}
        editing={editing}
        onOpenChange={setDialogOpen}
        onSaved={saved}
      />
      <DeleteQuickReplyDialog
        target={deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        onDeleted={removed}
      />
    </>
  );
}
