"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useState } from "react";
import {
  FiLogOut as LogOut,
  FiLink as Plug,
  FiRefreshCw as RefreshCw,
  FiZap as Zap,
} from "react-icons/fi";
import { toast } from "sonner";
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
import { apiFetch, errorMessage } from "@/lib/api";
import {
  cliVersionLabel,
  loginErrorMessage,
  type Subscription,
  type SubscriptionInfo,
  type SubscriptionParam,
  subscriptionStatus,
} from "@/lib/providers";
import { RiskDialog } from "./risk-dialog";
import { SubscriptionLoginDialog } from "./subscription-login-dialog";

const TONE = { ok: "ok", off: "secondary", error: "destructive" } as const;

type InfoState =
  | { status: "loading"; info: SubscriptionInfo | null }
  | { status: "ok"; info: SubscriptionInfo }
  | { status: "error"; info: SubscriptionInfo | null; message: string };

/** `GET /api/subscriptions/:kind`, com `reload()` (depois de conectar, desconectar e testar). */
function useSubscriptionInfo(param: SubscriptionParam) {
  const [state, setState] = useState<InfoState>({ status: "loading", info: null });
  const [version, setVersion] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` força uma consulta nova.
  useEffect(() => {
    let alive = true;
    setState((prev) => ({ status: "loading", info: prev.info }));
    apiFetch<SubscriptionInfo>(`/api/subscriptions/${param}`)
      .then((info) => {
        if (alive) setState({ status: "ok", info });
      })
      .catch((err: unknown) => {
        if (alive) {
          setState((prev) => ({ status: "error", info: prev.info, message: errorMessage(err) }));
        }
      });
    return () => {
      alive = false;
    };
  }, [param, version]);

  const reload = useCallback(() => setVersion((n) => n + 1), []);
  return { state, reload };
}

/**
 * Cartão de uma assinatura (Conta do Claude / Conta do ChatGPT): status, versão do CLI e
 * Conectar/Desconectar. O primeiro Conectar passa pelo aviso de risco.
 */
export function SubscriptionCard({ subscription }: { subscription: Subscription }) {
  const router = useRouter();
  const titleId = useId();
  const { param, brand, title } = subscription;
  const { state, reload } = useSubscriptionInfo(param);
  const info = state.info;
  const status = subscriptionStatus(info);
  const version = cliVersionLabel(info);
  const connected = status.tone === "ok";
  const loading = state.status === "loading" && info === null;
  const [testing, setTesting] = useState(false);
  const [riskOpen, setRiskOpen] = useState(false);
  const [acking, setAcking] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  const [leaving, setLeaving] = useState(false);

  function connect() {
    if (info?.riskAcknowledgedAt) setLoginOpen(true);
    else setRiskOpen(true);
  }

  async function acknowledge() {
    setAcking(true);
    try {
      await apiFetch(`/api/subscriptions/${param}/risk-ack`, { method: "POST", body: {} });
      setRiskOpen(false);
      setLoginOpen(true);
      reload();
      router.refresh();
    } catch (err) {
      toast.error(loginErrorMessage(err));
    } finally {
      setAcking(false);
    }
  }

  const onConnected = useCallback(() => {
    setLoginOpen(false);
    toast.success(`${title} conectada`);
    reload();
    router.refresh();
  }, [router, title, reload]);

  async function test() {
    if (!info?.providerId) return;
    setTesting(true);
    try {
      const res = await apiFetch<{ ok: boolean; error?: string }>(
        `/api/providers/${info.providerId}/test`,
        { method: "POST", body: {} },
      );
      if (res.ok) toast.success(`${title}: conexão funcionando`);
      else toast.error(`${title}: falhou`, { description: res.error ?? undefined });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTesting(false);
      reload();
      router.refresh();
    }
  }

  async function disconnect() {
    setLeaving(true);
    try {
      await apiFetch(`/api/subscriptions/${param}`, { method: "DELETE" });
      setConfirmOut(false);
      toast.success(`${title} desconectada`);
      reload();
      router.refresh();
    } catch (err) {
      toast.error(loginErrorMessage(err));
    } finally {
      setLeaving(false);
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-4 rounded-[22px] bg-card p-5 text-card-foreground shadow-(--surface-shadow)"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id={titleId} className="text-[17px] font-semibold">
            {title}
          </h2>
          <p className="text-footnote text-muted-foreground">
            {version ? <span className="font-mono">{version}</span> : null}
            {loading ? "Carregando…" : null}
          </p>
        </div>
        {loading ? (
          <span className="h-6 w-24 animate-pulse rounded-full bg-muted" aria-hidden="true" />
        ) : (
          <Badge variant={TONE[status.tone]} title={status.detail ?? undefined}>
            {status.label}
          </Badge>
        )}
      </div>
      {status.tone === "error" && status.detail ? (
        <p className="text-footnote break-words text-destructive">{status.detail}</p>
      ) : null}
      {state.status === "error" ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-(--radius-row) bg-destructive-soft px-3 py-2 text-footnote"
        >
          <span className="min-w-0 flex-1 break-words">
            Não deu para consultar a assinatura: {state.message}
          </span>
          <Button variant="ghost" size="xs" onClick={reload}>
            <RefreshCw data-icon="inline-start" />
            Tentar de novo
          </Button>
        </div>
      ) : null}
      <div className="mt-auto flex gap-2">
        {connected ? (
          <>
            <Button variant="secondary" disabled={leaving} onClick={() => setConfirmOut(true)}>
              <LogOut data-icon="inline-start" />
              Desconectar
            </Button>
            <Button variant="ghost" disabled={testing} onClick={() => void test()}>
              <Zap data-icon="inline-start" />
              {testing ? "Testando…" : "Testar"}
            </Button>
          </>
        ) : (
          <Button disabled={loading || acking || loginOpen} onClick={connect}>
            <Plug data-icon="inline-start" />
            {status.tone === "error" ? "Conectar de novo" : "Conectar"}
          </Button>
        )}
        {status.tone === "error" ? (
          <Button variant="ghost" disabled={leaving} onClick={() => setConfirmOut(true)}>
            Desconectar
          </Button>
        ) : null}
      </div>

      <RiskDialog
        open={riskOpen}
        brand={brand}
        busy={acking}
        onOpenChange={setRiskOpen}
        onConfirm={() => void acknowledge()}
      />

      <SubscriptionLoginDialog
        subscription={subscription}
        open={loginOpen}
        onOpenChange={setLoginOpen}
        onConnected={onConnected}
      />

      <Dialog open={confirmOut} onOpenChange={(open) => !leaving && setConfirmOut(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Desconectar a conta do {brand}?</DialogTitle>
            <DialogDescription>
              O login sai deste computador. Atendentes que usam esta assinatura deixam de responder
              até você escolher outro provedor.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" disabled={leaving} />}>
              Cancelar
            </DialogClose>
            <Button variant="destructive" disabled={leaving} onClick={() => void disconnect()}>
              {leaving ? "Desconectando…" : "Desconectar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
