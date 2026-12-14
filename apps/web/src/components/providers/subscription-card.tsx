"use client";

import { LogOut, Plug } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useId, useState } from "react";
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
import { apiFetch } from "@/lib/api";
import {
  loginErrorMessage,
  type Provider,
  type Subscription,
  subscriptionStatus,
} from "@/lib/providers";
import { RiskDialog } from "./risk-dialog";
import { SubscriptionLoginDialog } from "./subscription-login-dialog";

const TONE = { ok: "ok", off: "secondary", error: "destructive" } as const;

/**
 * Cartão de uma assinatura (Conta do Claude / Conta do ChatGPT): status, versão do CLI e
 * Conectar/Desconectar. O primeiro Conectar passa pelo aviso de risco.
 */
export function SubscriptionCard({
  subscription,
  provider,
}: {
  subscription: Subscription;
  provider: Provider | null;
}) {
  const router = useRouter();
  const titleId = useId();
  const { param, brand, title } = subscription;
  const status = subscriptionStatus(provider);
  const connected = status.tone === "ok";
  const [riskOpen, setRiskOpen] = useState(false);
  const [acking, setAcking] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  const [leaving, setLeaving] = useState(false);

  function connect() {
    if (provider?.riskAcknowledgedAt) setLoginOpen(true);
    else setRiskOpen(true);
  }

  async function acknowledge() {
    setAcking(true);
    try {
      await apiFetch(`/api/subscriptions/${param}/risk-ack`, { method: "POST", body: {} });
      setRiskOpen(false);
      setLoginOpen(true);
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
    router.refresh();
  }, [router, title]);

  async function disconnect() {
    setLeaving(true);
    try {
      await apiFetch(`/api/subscriptions/${param}`, { method: "DELETE" });
      setConfirmOut(false);
      toast.success(`${title} desconectada`);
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
            {provider?.cliVersion ? (
              <>
                Versão do CLI <span className="font-mono">{provider.cliVersion}</span>
              </>
            ) : (
              `Use os modelos da sua assinatura do ${brand}.`
            )}
          </p>
        </div>
        <Badge variant={TONE[status.tone]} title={status.detail ?? undefined}>
          {status.label}
        </Badge>
      </div>
      {status.tone === "error" && status.detail ? (
        <p className="text-footnote break-words text-destructive">{status.detail}</p>
      ) : null}
      <div className="mt-auto flex gap-2">
        {connected ? (
          <Button variant="secondary" disabled={leaving} onClick={() => setConfirmOut(true)}>
            <LogOut data-icon="inline-start" />
            Desconectar
          </Button>
        ) : (
          <Button disabled={acking || loginOpen} onClick={connect}>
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
