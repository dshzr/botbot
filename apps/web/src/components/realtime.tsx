"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { type ConversationPage, countLabel, handoffLabel, listPath } from "@/lib/conversations";
import { RealtimeClient, type RealtimeEvent, wsUrl } from "@/lib/realtime";

/**
 * Tempo real do painel: um único `RealtimeClient` para todas as telas (montado no layout), o
 * contador "Para responder" do menu e o aviso do navegador quando uma conversa passa para a
 * equipe (só se a permissão já foi dada; pedir é uma ação da pessoa na tela de Conversas).
 */

type Ctx = {
  client: RealtimeClient | null;
  count: string | null;
  refreshCount: () => void;
};

const RealtimeContext = createContext<Ctx>({ client: null, count: null, refreshCount: () => {} });

export function RealtimeProvider({
  apiBase,
  children,
}: {
  /** Base da API para o WebSocket ("" = mesma origem). */
  apiBase: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [client, setClient] = useState<RealtimeClient | null>(null);
  const [count, setCount] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadCount = useCallback(async () => {
    try {
      setCount(countLabel(await apiFetch<ConversationPage>(listPath("humano", ""))));
    } catch {
      // Sem contagem até a próxima tentativa; o menu continua funcionando.
    }
  }, []);

  const refreshCount = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void loadCount(), 400);
  }, [loadCount]);

  useEffect(() => {
    const c = new RealtimeClient({ url: wsUrl(apiBase, window.location) });
    setClient(c);
    const offReady = c.onReady(() => void loadCount());
    const offEvent = c.onEvent((event) => {
      if (event.type === "conversation.state" || event.type === "conversation.updated")
        refreshCount();
      if (event.type === "conversation.handoff") {
        refreshCount();
        notifyHandoff(event, (id) => router.push(`/conversas?c=${id}`));
      }
    });
    c.start();
    void loadCount();
    return () => {
      offReady();
      offEvent();
      c.stop();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [apiBase, loadCount, refreshCount, router]);

  return (
    <RealtimeContext.Provider value={{ client, count, refreshCount }}>
      {children}
    </RealtimeContext.Provider>
  );
}

function notifyHandoff(
  event: Extract<RealtimeEvent, { type: "conversation.handoff" }>,
  open: (conversationId: string) => void,
) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const { conversationId, reason } = event.payload;
  try {
    const n = new Notification("Conversa para responder", {
      body: handoffLabel(reason) ?? "Um cliente está esperando a equipe.",
      tag: `conversa-${conversationId}`,
    });
    n.onclick = () => {
      window.focus();
      open(conversationId);
      n.close();
    };
  } catch {
    // Alguns navegadores (celular) só notificam pelo service worker: fica só o contador.
  }
}

/** Contagem do menu ("3", "30+" ou `null` sem nada para responder). */
export function useHandoffCount(): { count: string | null; refresh: () => void } {
  const { count, refreshCount } = useContext(RealtimeContext);
  return { count, refresh: refreshCount };
}

/** Ouve os eventos do tempo real enquanto o componente está montado. */
export function useRealtimeEvent(handler: (event: RealtimeEvent) => void): void {
  const { client } = useContext(RealtimeContext);
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => client?.onEvent((e) => ref.current(e)), [client]);
}

/** Chamado a cada reconexão (depois de uma queda): recarregue o que a tela mostra. */
export function useRealtimeReconnect(handler: () => void): void {
  const { client } = useContext(RealtimeContext);
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(
    () =>
      client?.onReady((reconnected) => {
        if (reconnected) ref.current();
      }),
    [client],
  );
}
