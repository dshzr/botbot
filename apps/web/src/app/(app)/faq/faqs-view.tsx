"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  FiBookOpen as BookOpenText,
  FiPlus as Plus,
  FiSearch as Search,
  FiTrash2 as Trash2,
} from "react-icons/fi";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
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
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiFetch, errorMessage } from "@/lib/api";
import type { FaqSummary } from "@/lib/faq";

const SEARCH_DEBOUNCE_MS = 250;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function FaqsView({ initial }: { initial: FaqSummary[] }) {
  const [items, setItems] = useState(initial);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<FaqSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const firstRun = useRef(true);

  async function load(term: string) {
    const id = ++request.current;
    try {
      const qs = term.trim() ? `?q=${encodeURIComponent(term.trim())}` : "";
      const rows = await apiFetch<FaqSummary[]>(`/api/faqs${qs}`);
      if (id === request.current) setItems(rows);
    } catch (err) {
      if (id === request.current) toast.error(errorMessage(err));
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` só usa refs e setters.
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const timer = setTimeout(() => void load(q), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q]);

  async function remove(faq: FaqSummary) {
    setBusy(true);
    try {
      await apiFetch(`/api/faqs/${faq.id}`, { method: "DELETE" });
      toast.success("FAQ excluído");
      setDeleting(null);
      await load(q);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const searching = q.trim() !== "";
  const newButton = (label: string) => (
    <Button onClick={() => setCreating(true)}>
      <Plus data-icon="inline-start" />
      {label}
    </Button>
  );

  return (
    <>
      <PageHeader
        title="FAQ de Atendimento"
        subtitle="Perguntas, respostas e documentos que os atendentes consultam."
        action={items.length > 0 || searching ? newButton("Novo FAQ") : undefined}
      />

      {items.length === 0 && !searching ? (
        <EmptyState
          icon={BookOpenText}
          title="Nenhum FAQ ainda"
          action={newButton("Criar primeiro FAQ")}
        >
          Reúna perguntas e respostas, PDFs e páginas do seu site para o atendente responder com
          base no que é seu.
        </EmptyState>
      ) : (
        <>
          <div className="relative mb-4 min-w-0 sm:max-w-sm">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label="Buscar FAQs"
              placeholder="Buscar"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="pl-9"
            />
          </div>

          {items.length === 0 ? (
            <EmptyState icon={Search} title="Nenhum FAQ encontrado">
              Nenhum nome contém “{q.trim()}”.
            </EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-5">Nome</TableHead>
                  <TableHead className="hidden sm:table-cell">Conteúdo</TableHead>
                  <TableHead className="pr-5 text-right">
                    <span className="sr-only">Ações</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell className="pl-5">
                      <Link href={`/faq/${f.id}`} className="font-medium hover:text-primary">
                        {f.name}
                      </Link>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground sm:table-cell">
                      {count(f.entryCount, "pergunta", "perguntas")} ·{" "}
                      {count(f.sourceCount, "fonte", "fontes")}
                    </TableCell>
                    <TableCell className="pr-5 text-right">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-destructive hover:bg-destructive-soft"
                        aria-label={`Excluir ${f.name}`}
                        onClick={() => setDeleting(f)}
                      >
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </>
      )}

      <CreateDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={() => {
          setQ("");
          void load("");
        }}
      />

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir “{deleting?.name}”?</DialogTitle>
            <DialogDescription>
              As perguntas, as fontes e os arquivos deste FAQ são apagados. Isso não pode ser
              desfeito.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => deleting && void remove(deleting)}
            >
              Excluir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function CreateDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function criar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (!name) {
      setErro("Informe o nome.");
      return;
    }
    setErro(null);
    setEnviando(true);
    try {
      await apiFetch<FaqSummary>("/api/faqs", { method: "POST", body: { name } });
      form.reset();
      onOpenChange(false);
      onCreated();
    } catch (err) {
      setErro(errorMessage(err));
    } finally {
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
          <DialogTitle>Novo FAQ</DialogTitle>
          <DialogDescription>
            Dê um nome ao conjunto, como “Loja” ou “Entregas”. Depois você adiciona o conteúdo.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={criar} autoComplete="off">
          <Field>
            <FieldLabel htmlFor="novo-faq-nome">Nome</FieldLabel>
            <Input
              id="novo-faq-nome"
              name="name"
              required
              maxLength={100}
              placeholder="Ex.: Loja"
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
