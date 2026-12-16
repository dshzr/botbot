"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { FiInbox as InboxIcon, FiRotateCw as RotateCw } from "react-icons/fi";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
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
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api";
import type { AttendantSummary } from "@/lib/attendants";
import { CHANNEL_LABEL, type Inbox, inboxFailure, nextInboxIds } from "@/lib/inboxes";
import { ListGroup, SectionHeader, ToggleRow } from "./shared";

type Loaded = { inboxes: Inbox[]; names: Map<string, string> };

/**
 * Caixas de entrada do atendente. A fonte da verdade é a caixa (`attendantId`, R-X): ligar ou
 * desligar salva na hora pelo PUT `/api/attendants/:id/inboxes` com a lista exata, fora do
 * rascunho versionado do editor.
 */
export function InboxesSection({
  attendantId,
  attendantName,
}: {
  attendantId: string;
  attendantName: string;
}) {
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [stealing, setStealing] = useState<Inbox | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const [inboxes, attendants] = await Promise.all([
        apiFetch<Inbox[]>("/api/inboxes?status=ativa"),
        apiFetch<AttendantSummary[]>("/api/attendants"),
      ]);
      setData({ inboxes, names: new Map(attendants.map((a) => [a.id, a.name])) });
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const linked = data?.inboxes.filter((i) => i.attendantId === attendantId).map((i) => i.id) ?? [];

  async function save(inbox: Inbox, on: boolean) {
    setSaving(inbox.id);
    try {
      await apiFetch<Inbox[]>(`/api/attendants/${attendantId}/inboxes`, {
        method: "PUT",
        body: { inboxIds: nextInboxIds(linked, inbox.id, on) },
      });
      toast.success("Caixas de entrada salvas");
    } catch (err) {
      toast.error(inboxFailure(err).message);
    } finally {
      // Outras caixas podem ter mudado de atendente: relê tudo.
      await load();
      setSaving(null);
    }
  }

  function toggle(inbox: Inbox, on: boolean) {
    if (on && inbox.attendantId && inbox.attendantId !== attendantId) {
      setStealing(inbox);
      return;
    }
    void save(inbox, on);
  }

  const ownerName = (inbox: Inbox | null) =>
    inbox?.attendantId ? (data?.names.get(inbox.attendantId) ?? "outro atendente") : "";

  return (
    <>
      <SectionHeader title="Caixas de entrada">
        Em quais canais este atendente responde. Ligar ou desligar uma caixa salva na hora, fora do
        botão Salvar, e não cria versão nova.
      </SectionHeader>

      {failed ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-(--radius-card) bg-destructive-soft px-5 py-4 text-body text-destructive-strong"
        >
          <span className="mr-auto">Não deu para carregar as caixas de entrada.</span>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            <RotateCw data-icon="inline-start" />
            Tentar de novo
          </Button>
        </div>
      ) : !data ? (
        <div aria-busy="true" className="space-y-2">
          <span className="sr-only">Carregando caixas de entrada…</span>
          <Skeleton className="h-16 w-full rounded-(--radius-card)" />
          <Skeleton className="h-16 w-full rounded-(--radius-card)" />
        </div>
      ) : data.inboxes.length === 0 ? (
        <EmptyState
          icon={InboxIcon}
          title="Nenhuma caixa de entrada"
          action={
            <Link href="/caixas-de-entrada" className={buttonVariants({ variant: "secondary" })}>
              Abrir Caixas de Entrada
            </Link>
          }
        >
          Conecte um widget no seu site ou uma página pública em Caixas de Entrada e ligue a caixa
          aqui.
        </EmptyState>
      ) : (
        <ListGroup
          footer={
            <>
              Cada caixa é atendida por um atendente só. Para criar ou configurar caixas, abra{" "}
              <Link href="/caixas-de-entrada" className="text-primary hover:underline">
                Caixas de Entrada
              </Link>
              .
            </>
          }
        >
          {data.inboxes.map((inbox) => {
            const humano = inbox.mode === "humano";
            const other = inbox.attendantId !== null && inbox.attendantId !== attendantId;
            const description = humano
              ? "Em modo humano: só a equipe responde nesta caixa. Mude o modo na página da caixa."
              : other
                ? `${CHANNEL_LABEL[inbox.channel]} · Em uso por ${ownerName(inbox)}`
                : CHANNEL_LABEL[inbox.channel];
            return (
              <ToggleRow
                key={inbox.id}
                id={`caixa-${inbox.id}`}
                title={inbox.name}
                description={description}
                checked={inbox.attendantId === attendantId}
                disabled={humano || saving !== null}
                onCheckedChange={(on) => toggle(inbox, on)}
              />
            );
          })}
        </ListGroup>
      )}

      <Dialog open={stealing !== null} onOpenChange={(open) => !open && setStealing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Passar “{stealing?.name}” para {attendantName}?
            </DialogTitle>
            <DialogDescription>
              Hoje quem responde nessa caixa é {ownerName(stealing)}. Ao ligar aqui, ela sai de{" "}
              {ownerName(stealing)} e passa a ser atendida por {attendantName}.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button
              onClick={() => {
                const inbox = stealing;
                setStealing(null);
                if (inbox) void save(inbox, true);
              }}
            >
              Passar para {attendantName}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
