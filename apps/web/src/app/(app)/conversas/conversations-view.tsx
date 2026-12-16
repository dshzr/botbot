"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { FiBell as BellRing, FiMessageSquare as MessagesSquare, FiX as X } from "react-icons/fi";
import { ConversationList, type ListStatus } from "@/components/conversations/conversation-list";
import { Thread } from "@/components/conversations/thread";
import { useHandoffCount, useRealtimeEvent, useRealtimeReconnect } from "@/components/realtime";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import {
  type ConversationItem,
  type ConversationPage,
  type Filter,
  listPath,
  type QuickReply,
} from "@/lib/conversations";
import { cn } from "@/lib/utils";

const NOTIFY_DISMISSED = "botbot:avisos-dispensados";

/**
 * Pede a permissão de notificação só quando a pessoa clica (nunca ao abrir a tela). Negada ou
 * dispensada, fica só o contador do menu.
 */
function NotifyBanner() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    setShow(
      typeof Notification !== "undefined" &&
        Notification.permission === "default" &&
        localStorage.getItem(NOTIFY_DISMISSED) !== "1",
    );
  }, []);
  if (!show) return null;
  return (
    <div className="mb-3 flex items-center gap-3 rounded-(--radius-row) bg-info-soft px-4 py-2.5 text-body">
      <BellRing className="size-5 shrink-0 text-primary" aria-hidden="true" />
      <p className="min-w-0 flex-1">
        Receba um aviso do navegador quando um cliente pedir a equipe.
      </p>
      <Button
        size="sm"
        onClick={() => {
          void Notification.requestPermission().finally(() => setShow(false));
        }}
      >
        Ativar avisos
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Agora não"
        onClick={() => {
          localStorage.setItem(NOTIFY_DISMISSED, "1");
          setShow(false);
        }}
      >
        <X />
      </Button>
    </div>
  );
}

export function ConversationsView({
  initial,
  initialSelected,
  quickReplies,
}: {
  initial: ConversationPage;
  initialSelected: string | null;
  quickReplies: QuickReply[];
}) {
  const [filter, setFilter] = useState<Filter>("humano");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ConversationItem[]>(initial.items);
  const [cursor, setCursor] = useState<string | null>(initial.nextCursor);
  const [status, setStatus] = useState<ListStatus>("ready");
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<string | null>(initialSelected);
  // A conversa aberta segue o `?c=` da URL: o clique na notificação faz `router.push` para
  // `/conversas?c=<id>` com a tela já montada, e o `useState` acima não veria a troca. O
  // `replaceState` de `select` também atualiza `useSearchParams` (Next ≥ 14.1).
  const urlSelected = useSearchParams().get("c");
  useEffect(() => {
    if (urlSelected) setSelected(urlSelected);
  }, [urlSelected]);
  const { refresh: refreshCount } = useHandoffCount();
  const query = useRef({ filter, q });
  query.current = { filter, q };
  const loadedKey = useRef(`${filter}|${q}`);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadList = useCallback(async (quiet: boolean) => {
    const { filter: f, q: text } = query.current;
    if (!quiet) setStatus("loading");
    try {
      const page = await apiFetch<ConversationPage>(listPath(f, text));
      if (query.current.filter !== f || query.current.q !== text) return;
      setItems(page.items);
      setCursor(page.nextCursor);
      setStatus("ready");
    } catch {
      if (!quiet) setStatus("error");
    }
  }, []);

  const reloadSoon = useCallback(() => {
    if (reloadTimer.current) clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(() => void loadList(true), 300);
  }, [loadList]);

  // Filtro muda na hora; a busca espera a pessoa parar de digitar.
  useEffect(() => {
    // Compara com o último pedido (e não "primeira vez") para o StrictMode não recarregar à toa.
    const key = `${filter}|${q}`;
    if (key === loadedKey.current) return;
    loadedKey.current = key;
    const t = setTimeout(() => void loadList(false), q ? 300 : 0);
    return () => clearTimeout(t);
  }, [filter, q, loadList]);

  useEffect(
    () => () => {
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
    },
    [],
  );

  useRealtimeEvent((event) => {
    if (event.type !== "inbox.updated") reloadSoon();
  });
  useRealtimeReconnect(() => void loadList(true));

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await apiFetch<ConversationPage>(listPath(filter, q, cursor));
      setItems((list) => [...list, ...page.items.filter((i) => !list.some((x) => x.id === i.id))]);
      setCursor(page.nextCursor);
    } catch {
      setStatus("error");
    } finally {
      setLoadingMore(false);
    }
  }

  function select(id: string | null) {
    setSelected(id);
    window.history.replaceState(null, "", id ? `/conversas?c=${id}` : "/conversas");
  }

  return (
    <div>
      <header
        className={cn("mb-4 flex items-end justify-between gap-4", selected && "max-md:hidden")}
      >
        <h1 className="large-title">Conversas</h1>
      </header>
      <NotifyBanner />
      <div className="grid h-[calc(100dvh-15rem)] grid-cols-[minmax(0,1fr)] min-h-[26rem] overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow) max-md:has-[section]:h-[calc(100dvh-10rem)] md:h-[calc(100dvh-11rem)] md:grid-cols-[minmax(17rem,22rem)_1fr]">
        <div
          className={cn(
            "flex min-h-0 flex-col md:border-r md:border-border/70",
            selected && "max-md:hidden",
          )}
        >
          <ConversationList
            filter={filter}
            onFilter={setFilter}
            q={q}
            onQ={setQ}
            items={items}
            hasMore={cursor !== null}
            status={status}
            loadingMore={loadingMore}
            onRetry={() => void loadList(false)}
            onLoadMore={() => void loadMore()}
            selectedId={selected}
            onSelect={select}
          />
        </div>
        <div className={cn("min-h-0 min-w-0", !selected && "max-md:hidden")}>
          {selected ? (
            <Thread
              conversationId={selected}
              quickReplies={quickReplies}
              onBack={() => select(null)}
              onChanged={() => {
                reloadSoon();
                refreshCount();
              }}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
              <MessagesSquare className="size-10" aria-hidden="true" />
              <p className="text-body">Escolha uma conversa para ver as mensagens.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
