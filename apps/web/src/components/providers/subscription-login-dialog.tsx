"use client";

import { ExternalLink, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api";
import { loginErrorMessage, loginNeedsRestart, type Subscription } from "@/lib/providers";

/** Intervalo da consulta do status do login. */
export const LOGIN_POLL_MS = 2000;

type LoginStart = { loginId: string; url: string; userCode: string | null; needsCode: boolean };
type LoginState = { state: "aguardando" | "conectado" | "erro" | "expirado"; error: string | null };

type View =
  | { step: "starting" }
  | { step: "waiting"; login: LoginStart }
  | { step: "failed"; message: string; login: LoginStart | null; restart: boolean };

/**
 * Login da assinatura: começa o login no servidor (o CLI oficial), mostra o link (nova aba), o
 * código de dispositivo (ChatGPT) e o campo do código colado (Claude). Consulta o status a cada
 * 2 s até conectar; fechar o diálogo ou desmontar para a consulta.
 */
export function SubscriptionLoginDialog({
  subscription,
  open,
  onOpenChange,
  onConnected,
}: {
  subscription: Subscription;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: () => void;
}) {
  const { param, brand } = subscription;
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<View>({ step: "starting" });
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);

  // Começa (ou recomeça) o login a cada abertura e a cada "Começar de novo".
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` força um login novo.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setView({ step: "starting" });
    setCode("");
    setCodeError(null);
    apiFetch<LoginStart>(`/api/subscriptions/${param}/login`, { method: "POST", body: {} })
      .then((login) => {
        if (alive) setView({ step: "waiting", login });
      })
      .catch((err: unknown) => {
        if (alive) {
          setView({ step: "failed", message: loginErrorMessage(err), login: null, restart: true });
        }
      });
    return () => {
      alive = false;
    };
  }, [open, param, attempt]);

  const loginId = view.step === "waiting" ? view.login.loginId : null;

  // Consulta o status a cada 2 s enquanto o diálogo está aberto e o login espera.
  useEffect(() => {
    if (!open || !loginId || view.step !== "waiting") return;
    const login = view.login;
    let alive = true;
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const s = await apiFetch<LoginState>(`/api/subscriptions/${param}/login/${loginId}`);
        if (!alive) return;
        if (s.state === "conectado") {
          alive = false;
          onConnected();
        } else if (s.state !== "aguardando") {
          alive = false;
          setView({
            step: "failed",
            message: s.error ?? "O login não foi concluído. Tente de novo.",
            login,
            restart: true,
          });
        }
      } catch (err) {
        if (alive && loginNeedsRestart(err)) {
          alive = false;
          setView({ step: "failed", message: loginErrorMessage(err), login, restart: true });
        }
        // Outras falhas (rede): tenta de novo na próxima volta.
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void tick(), LOGIN_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [open, loginId, param, view, onConnected]);

  async function sendCode(e: FormEvent) {
    e.preventDefault();
    if (view.step !== "waiting" || sending) return;
    const value = code.trim();
    if (!value) {
      setCodeError("Cole o código mostrado na página de login.");
      return;
    }
    const login = view.login;
    setSending(true);
    setCodeError(null);
    try {
      await apiFetch(`/api/subscriptions/${param}/login/${login.loginId}/code`, {
        method: "POST",
        body: { code: value },
      });
    } catch (err) {
      if (loginNeedsRestart(err)) {
        setView({ step: "failed", message: loginErrorMessage(err), login, restart: true });
      } else {
        setCodeError(loginErrorMessage(err));
      }
    } finally {
      setSending(false);
    }
  }

  const login = view.step === "waiting" ? view.login : view.step === "failed" ? view.login : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Conectar a conta do {brand}</DialogTitle>
          <DialogDescription>
            O login é feito na página oficial do {brand}. O Botbot não vê a sua senha.
          </DialogDescription>
        </DialogHeader>

        {view.step === "starting" ? (
          <p
            className="flex items-center gap-2 rounded-(--radius-row) bg-muted/60 p-4 text-body text-muted-foreground"
            aria-live="polite"
          >
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            Preparando o login…
          </p>
        ) : null}

        {view.step === "failed" ? (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-(--radius-row) bg-destructive-soft p-4 text-body"
          >
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
            <p className="min-w-0 flex-1 break-words">{view.message}</p>
          </div>
        ) : null}

        {view.step === "waiting" && login ? (
          <ol className="space-y-4 text-body">
            <li className="space-y-2">
              <p>
                <span className="font-semibold">1.</span> Abra a página de login e entre com a sua
                conta do {brand}.
              </p>
              <a
                href={login.url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: "secondary", className: "w-full" })}
              >
                <ExternalLink data-icon="inline-start" />
                Abrir a página de login
              </a>
            </li>
            {login.userCode ? (
              <li className="space-y-2">
                <p>
                  <span className="font-semibold">2.</span> Digite este código na página:
                </p>
                <p className="rounded-(--radius-row) bg-muted/60 py-3 text-center font-mono text-[22px] font-semibold tracking-[0.2em] select-all">
                  {login.userCode}
                </p>
              </li>
            ) : null}
            {login.needsCode ? (
              <li>
                <form className="space-y-2" onSubmit={(e) => void sendCode(e)}>
                  <label htmlFor="codigo-login" className="block">
                    <span className="font-semibold">2.</span> Depois de entrar, a página mostra um
                    código. Cole o código aqui:
                  </label>
                  <Input
                    id="codigo-login"
                    aria-label="Cole o código aqui"
                    placeholder="Cole o código aqui"
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono"
                    value={code}
                    disabled={sending}
                    aria-invalid={codeError ? true : undefined}
                    onChange={(e) => setCode(e.target.value)}
                  />
                  {codeError ? (
                    <p role="alert" className="text-sm text-destructive">
                      {codeError}
                    </p>
                  ) : null}
                  <Button type="submit" className="w-full" disabled={sending || !code.trim()}>
                    {sending ? "Enviando…" : "Enviar código"}
                  </Button>
                </form>
              </li>
            ) : null}
            <li
              className="flex items-center gap-2 text-footnote text-muted-foreground"
              aria-live="polite"
            >
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              Esperando a confirmação do {brand}…
            </li>
          </ol>
        ) : null}

        <DialogFooter>
          <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
          {view.step === "failed" && view.restart ? (
            <Button onClick={() => setAttempt((n) => n + 1)}>
              <RotateCcw data-icon="inline-start" />
              Começar de novo
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
