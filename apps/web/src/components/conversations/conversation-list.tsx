"use client";

import {
  FiAlertCircle as CircleAlert,
  FiMessageSquare as MessagesSquare,
  FiSearch as Search,
} from "react-icons/fi";
import { useTimeZone } from "@/components/time-zone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type ConversationItem,
  contactName,
  FILTERS,
  type Filter,
  STATE_LABEL,
  shortTime,
} from "@/lib/conversations";
import { cn } from "@/lib/utils";

export type ListStatus = "loading" | "ready" | "error";

/** Lista à esquerda: filtros, busca, itens e "Carregar mais", com carregando/erro/vazio. */
export function ConversationList({
  filter,
  onFilter,
  q,
  onQ,
  items,
  hasMore,
  status,
  loadingMore,
  onRetry,
  onLoadMore,
  selectedId,
  onSelect,
}: {
  filter: Filter;
  onFilter: (f: Filter) => void;
  q: string;
  onQ: (q: string) => void;
  items: readonly ConversationItem[];
  hasMore: boolean;
  status: ListStatus;
  loadingMore: boolean;
  onRetry: () => void;
  onLoadMore: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const timeZone = useTimeZone();
  const empty = FILTERS.find((f) => f.value === filter)?.empty ?? "Nenhuma conversa";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2.5 p-3">
        <div className="@container">
          <Segmented
            aria-label="Filtro"
            size="sm"
            className="grid w-full grid-cols-2 gap-[3px] rounded-[1.1rem] @min-[26rem]:flex @min-[26rem]:gap-0 @min-[26rem]:rounded-full"
            value={filter}
            onValueChange={onFilter}
            options={FILTERS.map((f) => ({ value: f.value, label: f.label }))}
          />
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label="Buscar conversas"
            placeholder="Nome, telefone ou mensagem"
            className="pl-9"
            value={q}
            onChange={(e) => onQ(e.target.value)}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {status === "loading" ? (
          <div aria-busy="true" className="space-y-1 px-1">
            <span className="sr-only">Carregando conversas…</span>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex gap-3 rounded-(--radius-row) p-2.5">
                <Skeleton className="size-10 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-full" />
                </div>
              </div>
            ))}
          </div>
        ) : status === "error" ? (
          <div role="alert" className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <CircleAlert className="size-8 text-destructive" aria-hidden="true" />
            <p className="text-body">Não deu para carregar as conversas.</p>
            <Button variant="secondary" size="sm" onClick={onRetry}>
              Tentar de novo
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center text-muted-foreground">
            <MessagesSquare className="size-9" aria-hidden="true" />
            <p className="text-body">{q.trim() ? "Nada encontrado com essa busca" : empty}</p>
          </div>
        ) : (
          <>
            <ul aria-label="Conversas" className="space-y-0.5">
              {items.map((c) => {
                const name = contactName(c.contact);
                const selected = c.id === selectedId;
                return (
                  <li key={c.id}>
                    <a
                      href={`/conversas?c=${c.id}`}
                      aria-current={selected ? "true" : undefined}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                        e.preventDefault();
                        onSelect(c.id);
                      }}
                      className={cn(
                        "flex gap-3 rounded-(--radius-row) p-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selected ? "bg-sidebar-accent" : "hover:bg-muted/70",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-body font-semibold text-primary"
                      >
                        {name.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className="min-w-0 flex-1 truncate text-body font-semibold">
                            {name}
                          </span>
                          <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
                            {shortTime(c.lastMessageAt, timeZone)}
                          </span>
                        </span>
                        <span className="block truncate text-footnote text-muted-foreground">
                          {c.lastMessage?.direction === "out"
                            ? c.lastMessageFrom === "bot"
                              ? "Bot: "
                              : "Equipe: "
                            : ""}
                          {c.lastMessage?.text ?? (c.lastMessage ? "Anexo" : "Sem mensagens")}
                        </span>
                        <span className="mt-1 flex items-center gap-1.5">
                          <span className="min-w-0 truncate text-caption text-muted-foreground">
                            {c.inbox.title}
                          </span>
                          {filter === "todas" || c.state === "humano" ? (
                            <Badge
                              variant={
                                c.state === "humano"
                                  ? "atencao"
                                  : c.state === "bot"
                                    ? "default"
                                    : "secondary"
                              }
                              className="h-5 px-2 text-[11px]"
                            >
                              {STATE_LABEL[c.state]}
                            </Badge>
                          ) : null}
                        </span>
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
            {hasMore ? (
              <div className="flex justify-center pt-2">
                <Button variant="ghost" size="sm" disabled={loadingMore} onClick={onLoadMore}>
                  {loadingMore ? "Carregando…" : "Carregar mais"}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
