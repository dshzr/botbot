"use client";

import { useState } from "react";
import {
  FiHelpCircle as MessageCircleQuestion,
  FiEdit2 as Pencil,
  FiPlus as Plus,
  FiTrash2 as Trash2,
  FiX as X,
} from "react-icons/fi";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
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
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import { type FaqEntry, faqErrorMessage } from "@/lib/faq";

/** Perguntas e respostas manuais; cada uma vira um pedaço indexado pelo worker. */
export function EntriesTab({ faqId, initial }: { faqId: string; initial: FaqEntry[] }) {
  const [items, setItems] = useState(initial);
  // `undefined`: diálogo fechado; `null`: nova pergunta; entrada: edição.
  const [editing, setEditing] = useState<FaqEntry | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<FaqEntry | null>(null);
  const [busy, setBusy] = useState(false);

  async function reload() {
    setItems(await apiFetch<FaqEntry[]>(`/api/faqs/${faqId}/entries`));
  }

  async function remove(entry: FaqEntry) {
    setBusy(true);
    try {
      await apiFetch(`/api/faqs/${faqId}/entries/${entry.id}`, { method: "DELETE" });
      setDeleting(null);
      await reload();
      toast.success("Pergunta excluída");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const addButton = (
    <Button onClick={() => setEditing(null)}>
      <Plus data-icon="inline-start" />
      Adicionar pergunta
    </Button>
  );

  return (
    <>
      {items.length === 0 ? (
        <EmptyState icon={MessageCircleQuestion} title="Nenhuma pergunta ainda" action={addButton}>
          Escreva uma pergunta, as outras formas de perguntar a mesma coisa e a resposta.
        </EmptyState>
      ) : (
        <>
          <div className="mb-4 flex justify-end">{addButton}</div>
          <ul className="space-y-3">
            {items.map((e) => (
              <li
                key={e.id}
                className="rounded-(--radius-card) bg-card p-5 shadow-(--surface-shadow)"
              >
                <div className="flex items-start justify-between gap-3">
                  <h3 className="text-headline font-semibold">{e.question}</h3>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Editar ${e.question}`}
                      onClick={() => setEditing(e)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-destructive hover:bg-destructive-soft"
                      aria-label={`Excluir ${e.question}`}
                      onClick={() => setDeleting(e)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
                {e.variations.length > 0 ? (
                  <ul
                    aria-label="Variações"
                    className="mt-2 flex flex-wrap gap-1.5 text-footnote text-muted-foreground"
                  >
                    {e.variations.map((v) => (
                      <li key={v} className="rounded-full bg-muted px-2.5 py-0.5">
                        {v}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="mt-3 whitespace-pre-wrap text-body">{e.answer}</p>
              </li>
            ))}
          </ul>
        </>
      )}

      <EntryDialog
        // Recria o formulário a cada abertura, com os valores da entrada escolhida.
        key={editing === undefined ? "fechado" : (editing?.id ?? "nova")}
        faqId={faqId}
        open={editing !== undefined}
        entry={editing ?? null}
        onClose={() => setEditing(undefined)}
        onSaved={async () => {
          setEditing(undefined);
          await reload();
        }}
      />

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir esta pergunta?</DialogTitle>
            <DialogDescription>
              O atendente deixa de usar “{deleting?.question}”. Isso não pode ser desfeito.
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

function EntryDialog({
  faqId,
  open,
  entry,
  onClose,
  onSaved,
}: {
  faqId: string;
  open: boolean;
  entry: FaqEntry | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [question, setQuestion] = useState(entry?.question ?? "");
  const [answer, setAnswer] = useState(entry?.answer ?? "");
  const [variations, setVariations] = useState<string[]>(entry?.variations ?? []);
  const [draft, setDraft] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  function addVariation() {
    const v = draft.trim();
    if (!v) return;
    if (!variations.includes(v)) setVariations([...variations, v]);
    setDraft("");
  }

  async function salvar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!question.trim() || !answer.trim()) {
      setErro("Preencha a pergunta e a resposta.");
      return;
    }
    // Uma variação digitada e não adicionada ainda não deve se perder.
    const pending = draft.trim();
    const all = pending && !variations.includes(pending) ? [...variations, pending] : variations;
    setErro(null);
    setEnviando(true);
    try {
      const body = { question: question.trim(), variations: all, answer: answer.trim() };
      if (entry) {
        await apiFetch(`/api/faqs/${faqId}/entries/${entry.id}`, { method: "PATCH", body });
      } else {
        await apiFetch(`/api/faqs/${faqId}/entries`, { method: "POST", body });
      }
      await onSaved();
    } catch (err) {
      setErro(faqErrorMessage(err));
      setEnviando(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{entry ? "Editar pergunta" : "Nova pergunta"}</DialogTitle>
          <DialogDescription>
            As variações ajudam o atendente a reconhecer a mesma dúvida escrita de outro jeito.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={salvar} autoComplete="off" className="space-y-4">
          <Field>
            <FieldLabel htmlFor="faq-pergunta">Pergunta</FieldLabel>
            <Input
              id="faq-pergunta"
              value={question}
              maxLength={1000}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ex.: Vocês aceitam Pix?"
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="faq-variacao">Variações</FieldLabel>
            {variations.length > 0 ? (
              <ul aria-label="Variações adicionadas" className="flex flex-wrap gap-1.5">
                {variations.map((v) => (
                  <li
                    key={v}
                    className="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 pr-1 pl-2.5 text-footnote"
                  >
                    {v}
                    <button
                      type="button"
                      aria-label={`Remover variação ${v}`}
                      className="rounded-full p-0.5 hover:bg-background"
                      onClick={() => setVariations(variations.filter((x) => x !== v))}
                    >
                      <X className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex gap-2">
              <Input
                id="faq-variacao"
                aria-label="Nova variação"
                value={draft}
                maxLength={1000}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addVariation();
                  }
                }}
                placeholder="Outra forma de perguntar"
              />
              <Button type="button" variant="secondary" onClick={addVariation}>
                Adicionar variação
              </Button>
            </div>
          </Field>

          <Field>
            <FieldLabel htmlFor="faq-resposta">Resposta</FieldLabel>
            <Textarea
              id="faq-resposta"
              value={answer}
              maxLength={10_000}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder="Ex.: Sim, aceitamos Pix."
            />
            {erro ? <FieldError>{erro}</FieldError> : null}
          </Field>

          <DialogFooter>
            <DialogClose render={<Button type="button" variant="secondary" />}>
              Cancelar
            </DialogClose>
            <Button type="submit" disabled={enviando}>
              {enviando ? "Salvando…" : "Salvar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
