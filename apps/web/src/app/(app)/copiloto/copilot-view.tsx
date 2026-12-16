"use client";

import { cn } from "cn";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FiMessageSquare as MessagesSquare,
  FiPlus as Plus,
  FiPower as Power,
  FiRotateCcw as RotateCcw,
} from "react-icons/fi";
import { ActivationCard } from "@/components/copilot/activation-card";
import { CopilotChat } from "@/components/copilot/chat";
import { PageHeader } from "@/components/page-header";
import { useTimeZone } from "@/components/time-zone";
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
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type CopilotStatus,
  copilotApi,
  copilotErrorMessage,
  type ThreadSummary,
  usableProviders,
} from "@/lib/copilot";
import type { Provider } from "@/lib/providers";

type ListState =
  { status: "loading" } | { status: "error" } | { status: "ok"; threads: ThreadSummary[] };

function formatWhen(iso: string, timeZone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const sameDay =
    d.toLocaleDateString("pt-BR", { timeZone }) ===
    new Date().toLocaleDateString("pt-BR", { timeZone });
  return sameDay
    ? d.toLocaleTimeString("pt-BR", { timeZone, hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("pt-BR", { timeZone, day: "2-digit", month: "short" });
}

function ThreadList({
  state,
  selected,
  onSelect,
  onNew,
  onRetry,
}: {
  state: ListState;
  selected: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRetry: () => void;
}) {
  const timeZone = useTimeZone();
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <Button variant="secondary" size="sm" className="w-full justify-start" onClick={onNew}>
        <Plus data-icon="inline-start" />
        Nova conversa
      </Button>
      {state.status === "loading" ? (
        <div className="space-y-2 pt-1" role="status" aria-label="Carregando conversas">
          <Skeleton className="h-11 w-full rounded-(--radius-row)" />
          <Skeleton className="h-11 w-full rounded-(--radius-row)" />
        </div>
      ) : state.status === "error" ? (
        <div role="alert" className="space-y-2 px-1 pt-2 text-footnote text-muted-foreground">
          <p>Não deu para carregar as conversas.</p>
          <Button variant="ghost" size="xs" onClick={onRetry}>
            <RotateCcw data-icon="inline-start" />
            Tentar de novo
          </Button>
        </div>
      ) : state.threads.length === 0 ? (
        <p className="px-1 pt-2 text-footnote text-muted-foreground">
          Nenhuma conversa ainda. Mande o primeiro pedido.
        </p>
      ) : (
        <nav aria-label="Conversas do Copiloto" className="min-h-0 overflow-y-auto">
          <ul className="space-y-0.5">
            {state.threads.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  aria-current={t.id === selected ? "page" : undefined}
                  onClick={() => onSelect(t.id)}
                  className={cn(
                    "flex w-full flex-col items-start rounded-(--radius-row) px-3 py-2 text-left transition-colors hover:bg-muted",
                    t.id === selected && "bg-sidebar-accent text-primary hover:bg-sidebar-accent",
                  )}
                >
                  <span className="w-full truncate text-sm font-medium">{t.title}</span>
                  <span className="text-caption text-muted-foreground">
                    {formatWhen(t.updatedAt, timeZone)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}

/** Aba Copiloto: cartão de ativação; ativo, lista de conversas + chat. */
export function CopilotView({
  initialStatus,
  initialSelected,
  providers,
}: {
  initialStatus: CopilotStatus;
  initialSelected: string | null;
  providers: Provider[];
}) {
  const [selected, setSelected] = useState<string | null>(initialSelected);
  const [enabled, setEnabled] = useState(initialStatus.enabled);
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [listOpen, setListOpen] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [disableBusy, setDisableBusy] = useState(false);
  const [disableError, setDisableError] = useState<string | null>(null);
  const usable = useMemo(() => usableProviders(providers), [providers]);

  // `?c=<id>` abre a conversa; trocar só reescreve a URL (sem recarregar a página no servidor).
  const select = useCallback((id: string | null) => {
    setSelected(id);
    setListOpen(false);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("c", id);
    else url.searchParams.delete("c");
    window.history.replaceState(window.history.state, "", url);
  }, []);

  const loadList = useCallback(async (quiet = false) => {
    if (!quiet) setList({ status: "loading" });
    try {
      const { threads } = await copilotApi.threads();
      setList({ status: "ok", threads });
    } catch {
      setList((cur) => (quiet && cur.status === "ok" ? cur : { status: "error" }));
    }
  }, []);

  useEffect(() => {
    if (enabled) void loadList();
  }, [enabled, loadList]);

  const deactivated = useCallback(() => setEnabled(false), []);
  const refreshList = useCallback(() => void loadList(true), [loadList]);
  const created = useCallback(
    (id: string) => {
      select(id);
      void loadList(true);
    },
    [loadList, select],
  );
  const deleted = useCallback(() => {
    select(null);
    void loadList(true);
  }, [loadList, select]);

  async function disable() {
    setDisableBusy(true);
    setDisableError(null);
    try {
      await copilotApi.disable();
      setDisabling(false);
      setEnabled(false);
    } catch (err) {
      setDisableError(copilotErrorMessage(err, "Não deu para desativar. Tente de novo."));
    } finally {
      setDisableBusy(false);
    }
  }

  const threadList = (
    <ThreadList
      state={list}
      selected={selected}
      onSelect={select}
      onNew={() => select(null)}
      onRetry={() => void loadList()}
    />
  );

  return (
    <>
      <PageHeader
        title="Copiloto"
        subtitle="Peça em palavras simples e ele monta o Botbot por você."
        action={
          enabled ? (
            <div className="flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                className="lg:hidden"
                onClick={() => setListOpen(true)}
              >
                <MessagesSquare data-icon="inline-start" />
                Conversas
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setDisabling(true)}>
                <Power data-icon="inline-start" />
                Desativar
              </Button>
            </div>
          ) : null
        }
      />

      {!enabled ? (
        <ActivationCard onEnabled={() => setEnabled(true)} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <aside aria-label="Conversas" className="hidden lg:block">
            {threadList}
          </aside>
          <CopilotChat
            threadId={selected}
            providers={usable}
            onThreadCreated={created}
            onTurnDone={refreshList}
            onDeleted={deleted}
            onDeactivated={deactivated}
          />
        </div>
      )}

      <Sheet open={listOpen} onOpenChange={setListOpen}>
        <SheetContent
          side="bottom"
          className="glass-strong max-h-[85dvh] gap-0 rounded-t-(--radius-sheet) border-0 bg-transparent pb-6 lg:hidden"
        >
          <SheetHeader className="px-5 pt-5">
            <SheetTitle className="text-headline font-semibold">Conversas</SheetTitle>
          </SheetHeader>
          <div className="overflow-y-auto px-4">{threadList}</div>
        </SheetContent>
      </Sheet>

      <Dialog open={disabling} onOpenChange={(open) => !open && setDisabling(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Desativar o Copiloto?</DialogTitle>
            <DialogDescription>
              O que ele estiver fazendo para na hora. Suas conversas ficam guardadas e você pode
              ativar de novo quando quiser.
            </DialogDescription>
          </DialogHeader>
          {disableError ? (
            <p role="alert" className="text-body text-destructive-strong">
              {disableError}
            </p>
          ) : null}
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button variant="destructive" disabled={disableBusy} onClick={disable}>
              {disableBusy ? "Desativando…" : "Desativar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
