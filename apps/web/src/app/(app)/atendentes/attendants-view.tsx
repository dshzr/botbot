"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  FiCpu as Bot,
  FiGrid as LayoutGrid,
  FiList as List,
  FiMessageCircle as MessageCircle,
  FiPause as Pause,
  FiPlay as Play,
  FiPlus as Plus,
  FiSearch as Search,
  FiTrash2 as Trash2,
  FiX as X,
} from "react-icons/fi";
import { toast } from "sonner";
import { AttendantAvatar } from "@/components/attendant-avatar";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { useTimeZone } from "@/components/time-zone";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiFetch, errorMessage } from "@/lib/api";
import {
  type AttendantDetail,
  type AttendantSummary,
  formatDateTime,
  STATUS_LABEL,
} from "@/lib/attendants";

type View = "lista" | "grade";
type BulkAction = "pause" | "activate" | "delete";

const SEARCH_DEBOUNCE_MS = 250;

const BULK_DONE: Record<BulkAction, (n: number) => string> = {
  pause: (n) => (n === 1 ? "1 atendente pausado" : `${n} atendentes pausados`),
  activate: (n) => (n === 1 ? "1 atendente ativado" : `${n} atendentes ativados`),
  delete: (n) => (n === 1 ? "1 atendente excluído" : `${n} atendentes excluídos`),
};

const plural = (n: number) => (n === 1 ? "1 atendente" : `${n} atendentes`);

export function AttendantsView({
  initial,
  hasProviders,
}: {
  initial: AttendantSummary[];
  hasProviders: boolean;
}) {
  const timeZone = useTimeZone();
  const [items, setItems] = useState(initial);
  const [q, setQ] = useState("");
  const [view, setView] = useState<View>("lista");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const firstRun = useRef(true);

  async function load(term: string) {
    const id = ++request.current;
    try {
      const qs = term.trim() ? `?q=${encodeURIComponent(term.trim())}` : "";
      const rows = await apiFetch<AttendantSummary[]>(`/api/attendants${qs}`);
      // Só a resposta da busca mais recente vale (digitação rápida).
      if (id !== request.current) return;
      setItems(rows);
      setSelected((prev) => new Set(rows.filter((r) => prev.has(r.id)).map((r) => r.id)));
    } catch (err) {
      if (id === request.current) toast.error(errorMessage(err));
    }
  }

  // Busca com espera curta: a API filtra por `?q=`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` só usa refs e setters.
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const timer = setTimeout(() => void load(q), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q]);

  async function bulk(ids: string[], action: BulkAction) {
    if (ids.length === 0) return;
    setBusy(true);
    try {
      const { affected } = await apiFetch<{ affected: number }>("/api/attendants/bulk", {
        method: "POST",
        body: { ids, action },
      });
      toast.success(BULK_DONE[action](affected));
      setDeleting(null);
      setSelected(new Set());
      await load(q);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function toggle(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const allSelected = items.length > 0 && items.every((i) => selected.has(i.id));
  const someSelected = !allSelected && items.some((i) => selected.has(i.id));
  const selectedIds = items.filter((i) => selected.has(i.id)).map((i) => i.id);

  const newButton = (
    <Button onClick={() => setCreating(true)}>
      <Plus data-icon="inline-start" />
      Novo atendente
    </Button>
  );

  const searching = q.trim() !== "";

  return (
    <>
      <PageHeader
        title="Atendentes IA"
        subtitle="Quem responde seus clientes, com suas regras."
        action={items.length > 0 || searching ? newButton : undefined}
      />

      {items.length === 0 && !searching ? (
        <EmptyState icon={Bot} title="Nenhum atendente ainda" action={newButton}>
          {hasProviders ? (
            "Crie o primeiro atendente: dê um nome, escreva as instruções e escolha o modelo."
          ) : (
            <>
              Crie o primeiro atendente aqui. Para ele responder, cadastre também um{" "}
              <Link href="/configuracoes/provedores" className="text-primary hover:underline">
                provedor de IA
              </Link>
              .
            </>
          )}
        </EmptyState>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="relative min-w-0 flex-1 sm:max-w-sm">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Buscar atendentes"
                placeholder="Buscar"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className="pl-9"
              />
            </div>
            <Segmented
              aria-label="Visualização"
              className="ml-auto"
              value={view}
              onValueChange={setView}
              options={[
                { value: "lista", icon: <List />, ariaLabel: "Lista" },
                { value: "grade", icon: <LayoutGrid />, ariaLabel: "Grade" },
              ]}
            />
          </div>

          {items.length === 0 ? (
            <EmptyState icon={Search} title="Nenhum atendente encontrado">
              Nenhum nome contém “{q.trim()}”.
            </EmptyState>
          ) : view === "lista" ? (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-12 pl-5">
                    <Checkbox
                      aria-label="Selecionar todos"
                      checked={allSelected}
                      indeterminate={someSelected}
                      onCheckedChange={(on) =>
                        setSelected(on ? new Set(items.map((i) => i.id)) : new Set())
                      }
                    />
                  </TableHead>
                  <TableHead>Nome</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden sm:table-cell">Última mensagem</TableHead>
                  <TableHead className="pr-5 text-right">
                    <span className="sr-only">Ações</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((a) => (
                  <TableRow key={a.id} data-state={selected.has(a.id) ? "selected" : undefined}>
                    <TableCell className="pl-5">
                      <Checkbox
                        aria-label={`Selecionar ${a.name}`}
                        checked={selected.has(a.id)}
                        onCheckedChange={(on) => toggle(a.id, on)}
                      />
                    </TableCell>
                    <TableCell>
                      <Link
                        href={`/atendentes/${a.id}`}
                        className="flex items-center gap-3 font-medium hover:text-primary"
                      >
                        <AttendantAvatar name={a.name} avatarUrl={a.avatarUrl} />
                        <span className="truncate">{a.name}</span>
                      </Link>
                    </TableCell>
                    <TableCell>
                      <Badge variant={a.status === "active" ? "ok" : "secondary"}>
                        {STATUS_LABEL[a.status]}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      {formatDateTime(a.lastMessageAt, timeZone)}
                    </TableCell>
                    <TableCell className="pr-5 text-right">
                      <div className="flex justify-end gap-1">
                        <Link
                          href={`/atendentes/${a.id}/testar`}
                          aria-label="Conversar"
                          title={`Conversar com ${a.name}`}
                          className={buttonVariants({ variant: "ghost", size: "sm" })}
                        >
                          <MessageCircle data-icon="inline-start" />
                          <span className="max-sm:sr-only">Conversar</span>
                        </Link>
                        <Link
                          href={`/atendentes/${a.id}`}
                          className={buttonVariants({ variant: "ghost", size: "sm" })}
                        >
                          Editar
                        </Link>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-destructive hover:bg-destructive-soft"
                          aria-label={`Excluir ${a.name}`}
                          onClick={() => setDeleting([a.id])}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((a) => (
                <li
                  key={a.id}
                  className="relative flex flex-col gap-4 rounded-(--radius-card) bg-card p-5 shadow-(--surface-shadow) transition-shadow has-data-checked:ring-2 has-data-checked:ring-primary"
                >
                  <div className="flex items-start justify-between gap-3">
                    <AttendantAvatar
                      name={a.name}
                      avatarUrl={a.avatarUrl}
                      className="size-12 text-headline"
                    />
                    <Checkbox
                      aria-label={`Selecionar ${a.name}`}
                      checked={selected.has(a.id)}
                      onCheckedChange={(on) => toggle(a.id, on)}
                    />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <Link
                      href={`/atendentes/${a.id}`}
                      className="block truncate text-headline font-semibold hover:text-primary"
                    >
                      {a.name}
                    </Link>
                    <p className="text-footnote text-muted-foreground">
                      Última mensagem: {formatDateTime(a.lastMessageAt, timeZone)}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={a.status === "active" ? "ok" : "secondary"}>
                      {STATUS_LABEL[a.status]}
                    </Badge>
                    <Link
                      href={`/atendentes/${a.id}/testar`}
                      aria-label="Conversar"
                      title={`Conversar com ${a.name}`}
                      className={buttonVariants({ variant: "secondary", size: "sm" })}
                    >
                      <MessageCircle data-icon="inline-start" />
                      Conversar
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {selectedIds.length > 0 ? (
        <div
          role="toolbar"
          aria-label="Ações em lote"
          className="glass-strong fixed inset-x-4 bottom-24 z-30 mx-auto flex max-w-xl items-center gap-1 rounded-full p-1.5 pl-4 md:bottom-6 md:left-[calc(var(--sidebar-width)+1rem)]"
        >
          <span className="mr-auto text-body font-semibold whitespace-nowrap">
            {selectedIds.length === 1 ? "1 selecionado" : `${selectedIds.length} selecionados`}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void bulk(selectedIds, "activate")}
          >
            <Play data-icon="inline-start" />
            <span className="max-sm:sr-only">Ativar</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void bulk(selectedIds, "pause")}
          >
            <Pause data-icon="inline-start" />
            <span className="max-sm:sr-only">Pausar</span>
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={() => setDeleting(selectedIds)}
          >
            <Trash2 data-icon="inline-start" />
            <span className="max-sm:sr-only">Excluir</span>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Limpar seleção"
            onClick={() => setSelected(new Set())}
          >
            <X />
          </Button>
        </div>
      ) : null}

      <CreateDialog open={creating} onOpenChange={setCreating} />

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir {plural(deleting?.length ?? 0)}?</DialogTitle>
            <DialogDescription>
              A configuração e todas as versões são apagadas. Isso não pode ser desfeito.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => deleting && void bulk(deleting, "delete")}
            >
              Excluir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "Novo atendente": pede só o nome; cria com a config padrão e abre o editor. */
function CreateDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function criar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
    if (!name) {
      setErro("Informe o nome.");
      return;
    }
    setErro(null);
    setEnviando(true);
    try {
      const created = await apiFetch<AttendantDetail>("/api/attendants", {
        method: "POST",
        body: { name },
      });
      router.push(`/atendentes/${created.id}`);
    } catch (err) {
      setErro(errorMessage(err));
      setEnviando(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setErro(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Novo atendente</DialogTitle>
          <DialogDescription>
            Ele começa com instruções padrão; você ajusta tudo no editor.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={criar} autoComplete="off">
          <Field>
            <FieldLabel htmlFor="novo-atendente-nome">Nome</FieldLabel>
            <Input
              id="novo-atendente-nome"
              name="name"
              required
              maxLength={100}
              placeholder="Ex.: Ana"
              aria-invalid={erro ? true : undefined}
            />
            {erro ? <FieldError>{erro}</FieldError> : null}
          </Field>
          <DialogFooter className="mt-6">
            <DialogClose render={<Button type="button" variant="secondary" />}>
              Cancelar
            </DialogClose>
            <Button type="submit" disabled={enviando}>
              {enviando ? "Criando…" : "Criar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
