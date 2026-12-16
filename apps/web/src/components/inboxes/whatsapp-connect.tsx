"use client";

import { useEffect, useRef, useState } from "react";
import {
  FiRotateCw as RotateCw,
  FiShieldOff as ShieldAlert,
  FiSmartphone as Smartphone,
  FiSlash as Unplug,
} from "react-icons/fi";
import { toast } from "sonner";
import { Group } from "@/components/attendant-editor/shared";
import { useRealtimeEvent } from "@/components/realtime";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api";
import type { Inbox } from "@/lib/inboxes";
import {
  formatPairingCode,
  isE164,
  matchWhatsappEvent,
  normalizePhone,
  qrImageUrl,
  whatsappFailure,
  whatsappStatus,
} from "@/lib/whatsapp";
import { WhatsappStatus } from "./whatsapp-status";

/** Sem QR (ou código) nesse tempo depois de pedir, a tela oferece tentar de novo. */
const WAIT_MS = 30_000;
const PHONE_MESSAGE = "Use o número com DDI e DDD, como +55 11 98888-7777.";

type Method = "qr" | "code";

/**
 * Conexão da caixa WhatsApp: avisos (número pessoal e banimento), QR renovado ao vivo pelo
 * tempo real ou "Conectar com código" (telefone → código de 8 caracteres), status com número e
 * nome e "Desconectar". O QR, o código e o status chegam pelo WebSocket; os botões só publicam
 * o comando (202).
 */
export function WhatsappConnect({
  inbox,
  onInbox,
}: {
  inbox: Inbox;
  /** Caixa atualizada pelo tempo real (status, número, nome). */
  onInbox: (inbox: Inbox) => void;
}) {
  const status = whatsappStatus(inbox.config);
  const connected = status === "conectado" || status === "reconectando";
  const closed = inbox.status === "encerrada";
  const [method, setMethod] = useState<Method>("qr");
  const [waiting, setWaiting] = useState(status === "aguardando_leitura");
  const [timedOut, setTimedOut] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<"connect" | "pair" | "disconnect" | null>(null);
  const lastQr = useRef<string | null>(null);

  useRealtimeEvent((event) => {
    const match = matchWhatsappEvent(event, inbox.id);
    if (!match) return;
    if (match.kind === "inbox") {
      onInbox(match.inbox);
      return;
    }
    if (match.kind === "code") {
      setCode(formatPairingCode(match.code));
      setWaiting(false);
      setTimedOut(false);
      return;
    }
    const qr = match.qr;
    lastQr.current = qr;
    qrImageUrl(qr).then(
      (url) => {
        if (lastQr.current !== qr) return;
        setQrUrl(url);
        setWaiting(false);
        setTimedOut(false);
      },
      () => setFailure("Não deu para mostrar o QR code. Tente de novo."),
    );
  });

  // Conectou, caiu ou expirou: o QR e o código antigos não servem mais.
  useEffect(() => {
    if (status === "aguardando_leitura") return;
    lastQr.current = null;
    setQrUrl(null);
    setCode(null);
    setWaiting(false);
    setTimedOut(false);
  }, [status]);

  useEffect(() => {
    if (!waiting) return;
    setTimedOut(false);
    const t = setTimeout(() => setTimedOut(true), WAIT_MS);
    return () => clearTimeout(t);
  }, [waiting]);

  async function command(path: string, body?: unknown) {
    await apiFetch(`/api/inboxes/${inbox.id}/whatsapp/${path}`, { method: "POST", body });
  }

  async function connect() {
    setBusy("connect");
    setFailure(null);
    setMethod("qr");
    setCode(null);
    setQrUrl(null);
    lastQr.current = null;
    try {
      await command("connect");
      setWaiting(true);
    } catch (err) {
      setFailure(whatsappFailure(err).message);
    } finally {
      setBusy(null);
    }
  }

  async function pair(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const e164 = normalizePhone(phone);
    if (!isE164(e164)) {
      setPhoneError(PHONE_MESSAGE);
      return;
    }
    setBusy("pair");
    setFailure(null);
    setPhoneError(null);
    setCode(null);
    setQrUrl(null);
    lastQr.current = null;
    try {
      await command("pair", { phone: e164 });
      setWaiting(true);
    } catch (err) {
      const f = whatsappFailure(err);
      if (f.fields.phone) setPhoneError(f.fields.phone);
      else setFailure(f.message);
    } finally {
      setBusy(null);
    }
  }

  async function disconnect() {
    setBusy("disconnect");
    try {
      await command("disconnect");
      toast.success("Desconectando o WhatsApp…");
    } catch (err) {
      toast.error(whatsappFailure(err).message);
    } finally {
      setBusy(null);
    }
  }

  if (closed) {
    return (
      <Group label="WhatsApp">
        <WhatsappStatus config={inbox.config} />
      </Group>
    );
  }

  if (connected) {
    return (
      <Group
        label="WhatsApp"
        footer="Desconectar para o atendimento neste número até você conectar de novo."
      >
        <WhatsappStatus config={inbox.config} />
        <Button
          variant="secondary"
          disabled={busy === "disconnect"}
          onClick={() => void disconnect()}
        >
          <Unplug data-icon="inline-start" />
          {busy === "disconnect" ? "Desconectando…" : "Desconectar"}
        </Button>
      </Group>
    );
  }

  const retry = method === "qr" ? () => void connect() : null;

  return (
    <Group label="Conectar o WhatsApp">
      <WhatsappStatus config={inbox.config} />
      <Warnings />

      {method === "qr" ? (
        <section aria-label="QR code" className="space-y-4">
          {qrUrl ? (
            <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
              {/* biome-ignore lint/performance/noImgElement: data URL gerada no navegador. */}
              <img
                src={qrUrl}
                alt="QR code para conectar o WhatsApp"
                width={224}
                height={224}
                className="size-56 shrink-0 rounded-xl bg-white p-2"
              />
              <ol className="list-decimal space-y-1 pl-5 text-body">
                <li>Abra o WhatsApp no celular do número que vai atender.</li>
                <li>Entre na opção de conectar um aparelho.</li>
                <li>Aponte a câmera para este código.</li>
                <li className="list-none text-footnote text-muted-foreground">
                  O código se renova sozinho enquanto esta tela estiver aberta.
                </li>
              </ol>
            </div>
          ) : waiting && !timedOut ? (
            <div role="status" aria-label="Gerando o QR code" className="space-y-2">
              <Skeleton className="size-56 rounded-xl" />
              <p className="text-footnote text-muted-foreground">Gerando o QR code…</p>
            </div>
          ) : !timedOut && !failure ? (
            <Button disabled={busy === "connect"} onClick={() => void connect()}>
              {busy === "connect" ? "Pedindo o QR code…" : "Conectar com QR code"}
            </Button>
          ) : null}
          <Button
            variant="link"
            className="h-auto px-0"
            onClick={() => {
              setMethod("code");
              setFailure(null);
              setTimedOut(false);
            }}
          >
            Conectar com código
          </Button>
        </section>
      ) : (
        <section aria-label="Conectar com código" className="space-y-4">
          <form onSubmit={pair} noValidate className="space-y-3">
            <Field data-invalid={phoneError ? true : undefined}>
              <FieldLabel htmlFor="whatsapp-telefone">Número do WhatsApp</FieldLabel>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="whatsapp-telefone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  value={phone}
                  placeholder="+55 11 98888-7777"
                  aria-invalid={phoneError ? true : undefined}
                  className="max-w-64"
                  onChange={(e) => {
                    setPhone(e.target.value);
                    setPhoneError(null);
                  }}
                />
                <Button type="submit" disabled={busy === "pair"}>
                  {busy === "pair" ? "Pedindo o código…" : "Gerar código"}
                </Button>
              </div>
              {phoneError ? (
                <FieldError>{phoneError}</FieldError>
              ) : (
                <FieldDescription>Com DDI e DDD, como +55 11 98888-7777.</FieldDescription>
              )}
            </Field>
          </form>
          {code ? (
            <div className="space-y-2">
              <output
                aria-label="Código de pareamento"
                className="block w-fit rounded-xl bg-secondary px-5 py-3 font-mono text-3xl font-semibold tracking-[0.2em] tabular-nums"
              >
                {code}
              </output>
              <p className="text-body">
                No WhatsApp do celular, entre na opção de conectar um aparelho, escolha conectar com
                o número de telefone e digite este código.
              </p>
            </div>
          ) : waiting && !timedOut ? (
            <div role="status" aria-label="Gerando o código" className="space-y-2">
              <Skeleton className="h-14 w-56 rounded-xl" />
              <p className="text-footnote text-muted-foreground">Gerando o código…</p>
            </div>
          ) : null}
          <Button
            variant="link"
            className="h-auto px-0"
            onClick={() => {
              setMethod("qr");
              setFailure(null);
              setTimedOut(false);
            }}
          >
            Usar QR code
          </Button>
        </section>
      )}

      {timedOut || failure ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-body text-destructive">
          <span className="mr-auto">
            {failure ??
              (method === "qr"
                ? "O QR code está demorando para chegar."
                : "O código está demorando para chegar. Confira o número e gere de novo.")}
          </span>
          {retry ? (
            <Button variant="secondary" size="sm" onClick={retry}>
              <RotateCw data-icon="inline-start" />
              Tentar de novo
            </Button>
          ) : null}
        </div>
      ) : null}
    </Group>
  );
}

function Warnings() {
  return (
    <ul aria-label="Avisos" className="space-y-2">
      <li className="flex gap-3 rounded-(--radius-row) bg-info-soft px-4 py-3 text-body">
        <Smartphone className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <span>
          Se você usar seu número pessoal, o bot vai receber mensagens de família e amigos.
          Recomendado: um número só para o bot.
        </span>
      </li>
      <li className="flex gap-3 rounded-(--radius-row) bg-atencao-soft px-4 py-3 text-body">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-atencao-strong" aria-hidden="true" />
        <span>
          Risco de banimento: esta conexão não é a oficial do WhatsApp, que pode bloquear o número
          se ele mandar mensagens demais ou parecer automático. Mantenha um limite de envios
          moderado.
        </span>
      </li>
    </ul>
  );
}
