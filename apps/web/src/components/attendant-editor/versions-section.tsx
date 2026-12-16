"use client";

import { useEffect, useState } from "react";
import { FiEye as Eye, FiClock as History, FiRotateCcw as RotateCcw } from "react-icons/fi";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { useTimeZone } from "@/components/time-zone";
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
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";
import { type AttendantDetail, type AttendantVersion, formatDateTime } from "@/lib/attendants";
import type { Provider } from "@/lib/providers";
import type { Owner } from "./access-section";
import { SectionHeader } from "./shared";

/** Versões: cada "Salvar" grava uma; restaurar copia a antiga para uma versão nova. */
export function VersionsSection({
  attendantId,
  currentVersion,
  owner,
  providers,
  dirty,
  onRestored,
}: {
  attendantId: string;
  currentVersion: { id: string; number: number };
  owner: Owner;
  providers: Provider[];
  dirty: boolean;
  onRestored: (detail: AttendantDetail) => void;
}) {
  const timeZone = useTimeZone();
  const [versions, setVersions] = useState<AttendantVersion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [restoring, setRestoring] = useState<AttendantVersion | null>(null);
  const [viewing, setViewing] = useState<AttendantVersion | null>(null);
  const [busy, setBusy] = useState(false);

  // Recarrega quando a versão atual muda (salvar ou restaurar).
  // biome-ignore lint/correctness/useExhaustiveDependencies: a versão atual é o gatilho da recarga.
  useEffect(() => {
    let alive = true;
    setFailed(false);
    apiFetch<AttendantVersion[]>(`/api/attendants/${attendantId}/versions`)
      .then((rows) => alive && setVersions(rows))
      .catch((err: unknown) => {
        if (!alive) return;
        setFailed(true);
        toast.error(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [attendantId, currentVersion.id]);

  async function restore(v: AttendantVersion) {
    setBusy(true);
    try {
      const detail = await apiFetch<AttendantDetail>(
        `/api/attendants/${attendantId}/versions/${v.id}/restore`,
        { method: "POST", body: {} },
      );
      setRestoring(null);
      toast.success(`Versão ${v.number} restaurada como versão ${detail.version.number}`);
      onRestored(detail);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const author = (id: string) => (id === owner.id ? "você" : "outra pessoa");
  const providerName = (id: string | null) =>
    id ? (providers.find((p) => p.id === id)?.name ?? "Provedor removido") : null;

  return (
    <>
      <SectionHeader title="Versões">
        Cada vez que você salva, uma versão nova é gravada. Restaurar não apaga nada: a versão
        escolhida vira a mais nova.
      </SectionHeader>

      {failed && !versions ? (
        <EmptyState icon={History} title="Não deu para carregar as versões">
          Tente abrir esta seção de novo em instantes.
        </EmptyState>
      ) : !versions ? (
        <div className="space-y-px overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow)">
          {[0, 1].map((i) => (
            <div key={i} className="flex items-center gap-4 px-5 py-4">
              <Skeleton className="h-10 flex-1 rounded-xl" />
            </div>
          ))}
        </div>
      ) : (
        <ul
          aria-label="Versões"
          className="divide-y divide-border/70 overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow)"
        >
          {versions.map((v) => {
            const current = v.id === currentVersion.id;
            return (
              <li key={v.id} className="flex items-center gap-4 px-5 py-3.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-info-soft text-footnote font-semibold text-primary">
                  {v.number}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-headline font-medium">
                    Versão {v.number}
                    {current ? <Badge variant="ok">Atual</Badge> : null}
                  </p>
                  <p className="truncate text-footnote text-muted-foreground">
                    {formatDateTime(v.createdAt, timeZone)} · por {author(v.createdBy)}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setViewing(v)}>
                    <Eye data-icon="inline-start" />
                    Ver
                  </Button>
                  {current ? null : (
                    <Button variant="secondary" size="sm" onClick={() => setRestoring(v)}>
                      <RotateCcw data-icon="inline-start" />
                      Restaurar
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Versão {viewing?.number}</DialogTitle>
            <DialogDescription>
              {viewing
                ? `${formatDateTime(viewing.createdAt, timeZone)} · por ${author(viewing.createdBy)}`
                : null}
            </DialogDescription>
          </DialogHeader>
          {viewing ? (
            <dl className="space-y-4 text-body">
              <div className="space-y-1">
                <dt className="section-label px-0">Modelo</dt>
                <dd>
                  {viewing.config.model.providerId ? (
                    <>
                      {providerName(viewing.config.model.providerId)}
                      {" · "}
                      <span className="font-mono text-sm">
                        {viewing.config.model.model ?? "sem modelo"}
                      </span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">Nenhum escolhido</span>
                  )}
                </dd>
              </div>
              <div className="space-y-1">
                <dt className="section-label px-0">Instruções</dt>
                <dd className="max-h-72 overflow-y-auto rounded-xl bg-input px-3 py-2.5 whitespace-pre-wrap">
                  {viewing.config.prompt.instructions || (
                    <span className="text-muted-foreground">Vazias</span>
                  )}
                </dd>
              </div>
            </dl>
          ) : null}
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Fechar</DialogClose>
            {viewing && viewing.id !== currentVersion.id ? (
              <Button
                onClick={() => {
                  setRestoring(viewing);
                  setViewing(null);
                }}
              >
                <RotateCcw data-icon="inline-start" />
                Restaurar
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={restoring !== null} onOpenChange={(open) => !open && setRestoring(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restaurar a versão {restoring?.number}?</DialogTitle>
            <DialogDescription>
              A configuração dela vira a versão {currentVersion.number + 1}. Nome, foto e status não
              mudam.
              {dirty ? " Suas alterações não salvas serão descartadas." : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button disabled={busy} onClick={() => restoring && void restore(restoring)}>
              Restaurar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
