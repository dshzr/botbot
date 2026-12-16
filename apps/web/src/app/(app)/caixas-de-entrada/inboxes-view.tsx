"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  FiInbox as InboxIcon,
  FiPlus as Plus,
  FiRotateCw as RotateCw,
  FiSearch as Search,
  FiAlertTriangle as TriangleAlert,
} from "react-icons/fi";
import { EmptyState } from "@/components/empty-state";
import { ConnectDialog } from "@/components/inboxes/connect-dialog";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Segmented } from "@/components/ui/segmented";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiFetch } from "@/lib/api";
import type { AttendantSummary } from "@/lib/attendants";
import {
  CHANNEL_LABEL,
  type Inbox,
  type InboxStatus,
  MODE_LABEL,
  MODE_OPTIONS,
  needsAttendantWarning,
} from "@/lib/inboxes";

type Filters = { status: InboxStatus; q: string; channel: string; target: string; mode: string };

const SEARCH_DEBOUNCE_MS = 250;
const INITIAL: Filters = { status: "ativa", q: "", channel: "", target: "", mode: "" };

function query(f: Filters): string {
  const p = new URLSearchParams({ status: f.status });
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.channel) p.set("channel", f.channel);
  if (f.target) p.set("target", f.target);
  if (f.mode) p.set("mode", f.mode);
  return p.toString();
}

/** Lista das caixas: abas Em uso / Encerradas, busca e filtros por canal, destino e modo. */
export function InboxesView({
  initial,
  attendants,
}: {
  initial: Inbox[];
  attendants: AttendantSummary[];
}) {
  const [items, setItems] = useState(initial);
  const [filters, setFilters] = useState<Filters>(INITIAL);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const request = useRef(0);
  const firstRun = useRef(true);
  const names = new Map(attendants.map((a) => [a.id, a.name]));

  async function load(f: Filters) {
    const id = ++request.current;
    setLoading(true);
    setFailed(false);
    try {
      const rows = await apiFetch<Inbox[]>(`/api/inboxes?${query(f)}`);
      // Só a resposta do pedido mais recente vale (digitação rápida).
      if (id === request.current) setItems(rows);
    } catch {
      if (id === request.current) setFailed(true);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` só usa refs e setters.
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const timer = setTimeout(() => void load(filters), filters.q ? SEARCH_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [filters]);

  const set = (patch: Partial<Filters>) => setFilters((prev) => ({ ...prev, ...patch }));
  const filtering = Boolean(filters.q.trim() || filters.channel || filters.target || filters.mode);
  const nothingYet = !filtering && filters.status === "ativa" && items.length === 0 && !failed;

  const connectButton = (
    <Button onClick={() => setConnecting(true)}>
      <Plus data-icon="inline-start" />
      Conectar caixa de entrada
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Caixas de Entrada"
        subtitle="Os canais por onde as conversas chegam."
        action={nothingYet ? undefined : connectButton}
      />

      {nothingYet && !loading ? (
        <EmptyState icon={InboxIcon} title="Nenhuma caixa de entrada ainda" action={connectButton}>
          Conecte um widget no seu site ou uma página pública e escolha o atendente que responde.
        </EmptyState>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Segmented
              aria-label="Situação"
              value={filters.status}
              onValueChange={(status) => set({ status })}
              options={[
                { value: "ativa", label: "Em uso" },
                { value: "encerrada", label: "Encerradas" },
              ]}
            />
            <div className="relative min-w-0 flex-1 basis-56 sm:max-w-xs">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Buscar caixas"
                placeholder="Buscar"
                value={filters.q}
                onChange={(e) => set({ q: e.target.value })}
                className="pl-9"
              />
            </div>
          </div>
          <div className="mb-5 grid grid-cols-1 gap-2 sm:grid-cols-3 lg:max-w-3xl">
            <NativeSelect
              aria-label="Canal"
              size="sm"
              value={filters.channel}
              onChange={(e) => set({ channel: e.target.value })}
            >
              <NativeSelectOption value="">Todos os canais</NativeSelectOption>
              <NativeSelectOption value="widget">{CHANNEL_LABEL.widget}</NativeSelectOption>
              <NativeSelectOption value="pagina_publica">
                {CHANNEL_LABEL.pagina_publica}
              </NativeSelectOption>
            </NativeSelect>
            <NativeSelect
              aria-label="Destino"
              size="sm"
              value={filters.target}
              onChange={(e) => set({ target: e.target.value })}
            >
              <NativeSelectOption value="">Atendente ou humano</NativeSelectOption>
              <NativeSelectOption value="atendente">Com atendente</NativeSelectOption>
              <NativeSelectOption value="humano">Só humano</NativeSelectOption>
            </NativeSelect>
            <NativeSelect
              aria-label="Modo"
              size="sm"
              value={filters.mode}
              onChange={(e) => set({ mode: e.target.value })}
            >
              <NativeSelectOption value="">Todos os modos</NativeSelectOption>
              {MODE_OPTIONS.map((o) => (
                <NativeSelectOption key={o.value} value={o.value}>
                  {o.title}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>

          {failed ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 rounded-(--radius-card) bg-destructive-soft px-5 py-4 text-body text-destructive-strong"
            >
              <span className="mr-auto">Não deu para carregar as caixas de entrada.</span>
              <Button variant="secondary" size="sm" onClick={() => void load(filters)}>
                <RotateCw data-icon="inline-start" />
                Tentar de novo
              </Button>
            </div>
          ) : items.length === 0 ? (
            loading ? (
              <p aria-busy="true" className="py-10 text-center text-body text-muted-foreground">
                Carregando…
              </p>
            ) : (
              <EmptyState
                icon={filtering ? Search : InboxIcon}
                title={
                  filtering
                    ? "Nenhuma caixa encontrada"
                    : filters.status === "encerrada"
                      ? "Nenhuma caixa encerrada"
                      : "Nenhuma caixa em uso"
                }
              >
                {filtering ? "Mude a busca ou os filtros." : null}
              </EmptyState>
            )
          ) : (
            <Table aria-busy={loading || undefined} className={loading ? "opacity-60" : undefined}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-5">Nome</TableHead>
                  <TableHead className="hidden sm:table-cell">Canal</TableHead>
                  <TableHead className="hidden md:table-cell">Modo</TableHead>
                  <TableHead className="hidden sm:table-cell">Atendente</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((inbox) => {
                  const attendant = inbox.attendantId ? names.get(inbox.attendantId) : null;
                  const warn =
                    inbox.status === "ativa" &&
                    needsAttendantWarning(inbox.mode, inbox.attendantId);
                  const attendantLabel =
                    inbox.mode === "humano" ? "—" : (attendant ?? "Sem atendente");
                  return (
                    <TableRow key={inbox.id}>
                      <TableCell className="pl-5">
                        <Link
                          href={`/caixas-de-entrada/${inbox.id}`}
                          className="block min-w-0 font-medium hover:text-primary"
                        >
                          <span className="block truncate">{inbox.name}</span>
                          {/* No celular, canal, modo e atendente vão embaixo do nome. */}
                          <span className="block truncate text-footnote font-normal text-muted-foreground sm:hidden">
                            {CHANNEL_LABEL[inbox.channel]} · {MODE_LABEL[inbox.mode]} ·{" "}
                            {attendantLabel}
                          </span>
                        </Link>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <Badge variant="secondary">{CHANNEL_LABEL[inbox.channel]}</Badge>
                      </TableCell>
                      <TableCell className="hidden text-muted-foreground md:table-cell">
                        {MODE_LABEL[inbox.mode]}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        {warn ? (
                          <span className="inline-flex items-center gap-1.5 text-atencao-strong">
                            <TriangleAlert className="size-4" aria-hidden="true" />
                            Sem atendente
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{attendantLabel}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </>
      )}

      <ConnectDialog open={connecting} onOpenChange={setConnecting} attendants={attendants} />
    </>
  );
}
