"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  FiGlobe as Globe,
  FiLink as Plug,
  FiPlus as Plus,
  FiServer as Server,
} from "react-icons/fi";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";
import { type ConnectorView, KIND_LABEL, statusLabel } from "@/lib/connectors";

const count = (n: number) => `${n} ${n === 1 ? "ferramenta" : "ferramentas"}`;

/** Lista de conectores (HTTP e MCP) com status, total de ferramentas e o botão de criar. */
export function ConnectorsView() {
  const [items, setItems] = useState<ConnectorView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const { connectors } = await apiFetch<{ connectors: ConnectorView[] }>("/api/connectors");
      setItems(connectors);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const newButton = (label: string) => (
    <Button onClick={() => setChoosing(true)}>
      <Plus data-icon="inline-start" />
      {label}
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Conectores"
        subtitle="Ferramentas e sistemas que os atendentes podem usar."
        action={items && items.length > 0 ? newButton("Nova ferramenta") : undefined}
      />

      {error ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-(--radius-card) bg-card p-5 shadow-(--surface-shadow)"
        >
          <p className="text-body text-destructive">Não deu para carregar os conectores. {error}</p>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            Tentar de novo
          </Button>
        </div>
      ) : items === null ? (
        <div
          role="status"
          aria-busy="true"
          aria-label="Carregando conectores"
          className="space-y-2"
        >
          <Skeleton className="h-16 w-full rounded-(--radius-card)" />
          <Skeleton className="h-16 w-full rounded-(--radius-card)" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={Plug}
          title="Nenhum conector ainda"
          action={newButton("Criar ferramenta")}
        >
          Ligue o atendente aos seus sistemas: consultar um pedido, ver a agenda, buscar um
          cadastro.
        </EmptyState>
      ) : (
        <ul
          aria-label="Conectores"
          className="divide-y divide-border/70 overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow)"
        >
          {items.map((c) => {
            const status = statusLabel(c.status);
            const Icon = c.kind === "mcp" ? Server : Globe;
            return (
              <li key={c.id}>
                <Link
                  href={`/conectores/${c.id}`}
                  className="flex items-center gap-3 px-5 py-4 hover:bg-muted/50"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-info-soft text-primary">
                    <Icon className="size-5" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="block truncate text-footnote text-muted-foreground">
                      {KIND_LABEL[c.kind]} · {count(c.toolsCount)}
                    </span>
                    {c.status === "error" && c.lastError ? (
                      <span className="block truncate text-footnote text-destructive">
                        {c.lastError}
                      </span>
                    ) : null}
                  </span>
                  <Badge variant={status.variant} title={c.lastError ?? undefined}>
                    {status.label}
                  </Badge>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Nova ferramenta</DialogTitle>
            <DialogDescription>
              Escolha como o atendente vai falar com o seu sistema.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Link
              href="/conectores/novo?tipo=http"
              className="flex items-start gap-3 rounded-(--radius-row) bg-muted/50 p-4 hover:bg-muted"
            >
              <Globe className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
              <span>
                <span className="block font-medium">{KIND_LABEL.http}</span>
                <span className="block text-footnote text-muted-foreground">
                  Chama uma URL da sua API (GET, POST…) com os dados da conversa.
                </span>
              </span>
            </Link>
            <Link
              href="/conectores/novo?tipo=mcp"
              className="flex items-start gap-3 rounded-(--radius-row) bg-muted/50 p-4 hover:bg-muted"
            >
              <Server className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
              <span>
                <span className="block font-medium">{KIND_LABEL.mcp}</span>
                <span className="block text-footnote text-muted-foreground">
                  Usa as ferramentas de um servidor MCP já pronto.
                </span>
              </span>
            </Link>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
