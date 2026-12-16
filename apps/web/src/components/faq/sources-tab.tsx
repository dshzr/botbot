"use client";

import { useCallback, useEffect, useState } from "react";
import {
  FiFileText as FileText,
  FiGlobe as Globe,
  FiLink2 as Link2,
  FiRefreshCw as RefreshCw,
  FiTrash2 as Trash2,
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
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api";
import {
  type FaqSource,
  faqErrorMessage,
  formatBytes,
  hasAcceptedExtension,
  isPending,
  MAX_UPLOAD_BYTES,
} from "@/lib/faq";
import { SourceStatus } from "./source-status";
import { UploadDropzone } from "./upload-dropzone";

const POLL_MS = 3000;

/** Fontes do FAQ (arquivos e páginas) com status vivo enquanto alguma estiver pendente. */
export function SourcesTab({ faqId, initial }: { faqId: string; initial: FaqSource[] }) {
  const [items, setItems] = useState(initial);
  const [erro, setErro] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [sending, setSending] = useState(false);
  const [deleting, setDeleting] = useState<FaqSource | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setItems(await apiFetch<FaqSource[]>(`/api/faqs/${faqId}/sources`));
  }, [faqId]);

  const pending = items.some(isPending);

  // Consulta a cada 3 s só enquanto há fonte na fila ou processando; para ao desmontar.
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void reload().catch(() => {}), POLL_MS);
    return () => clearInterval(timer);
  }, [pending, reload]);

  async function upload(file: File) {
    setErro(null);
    if (!hasAcceptedExtension(file.name)) {
      setErro(
        `“${file.name}”: este tipo de arquivo não é suportado. Envie PDF, DOCX, TXT ou Markdown.`,
      );
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setErro(`“${file.name}”: o arquivo passa de 20 MB.`);
      return;
    }
    setSending(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const source = await apiFetch<FaqSource>(`/api/faqs/${faqId}/sources/upload`, {
        method: "POST",
        body: form,
      });
      setItems((prev) => [source, ...prev.filter((s) => s.id !== source.id)]);
    } catch (err) {
      setErro(`“${file.name}”: ${faqErrorMessage(err)}`);
    } finally {
      setSending(false);
    }
  }

  async function addUrl(event: React.FormEvent) {
    event.preventDefault();
    const value = url.trim();
    if (!value) return;
    setErro(null);
    setSending(true);
    try {
      const source = await apiFetch<FaqSource>(`/api/faqs/${faqId}/sources/url`, {
        method: "POST",
        body: { url: value },
      });
      setItems((prev) => [source, ...prev.filter((s) => s.id !== source.id)]);
      setUrl("");
    } catch (err) {
      setErro(faqErrorMessage(err));
    } finally {
      setSending(false);
    }
  }

  async function refresh(source: FaqSource) {
    try {
      const updated = await apiFetch<FaqSource>(`/api/faqs/${faqId}/sources/${source.id}/refresh`, {
        method: "POST",
      });
      setItems((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    } catch (err) {
      toast.error(faqErrorMessage(err));
    }
  }

  async function remove(source: FaqSource) {
    setBusy(true);
    try {
      await apiFetch(`/api/faqs/${faqId}/sources/${source.id}`, { method: "DELETE" });
      setItems((prev) => prev.filter((s) => s.id !== source.id));
      setDeleting(null);
    } catch (err) {
      toast.error(faqErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="space-y-4">
        <UploadDropzone onFile={(f) => void upload(f)} disabled={sending} />

        <form onSubmit={addUrl} className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Link2
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="url"
              aria-label="Endereço da página"
              placeholder="https://seusite.com.br/perguntas"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="pl-9"
            />
          </div>
          <Button type="submit" variant="secondary" disabled={sending || !url.trim()}>
            Adicionar página
          </Button>
        </form>

        {erro ? (
          <p role="alert" className="text-footnote text-destructive-strong">
            {erro}
          </p>
        ) : null}
      </div>

      <div className="mt-6">
        {items.length === 0 ? (
          <EmptyState icon={FileText} title="Nenhuma fonte ainda">
            Envie PDFs, documentos ou o endereço de uma página: o atendente passa a consultá-los.
          </EmptyState>
        ) : (
          <ul aria-label="Fontes" className="space-y-3">
            {items.map((s) => (
              <li
                key={s.id}
                className="flex items-start gap-3 rounded-(--radius-card) bg-card p-4 shadow-(--surface-shadow)"
              >
                <span className="mt-0.5 text-muted-foreground">
                  {s.kind === "url" ? (
                    <Globe className="size-5" />
                  ) : (
                    <FileText className="size-5" />
                  )}
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="truncate text-body font-medium">{s.title}</p>
                  <p className="truncate text-footnote text-muted-foreground">
                    {s.kind === "url" ? s.url : formatBytes(s.sizeBytes)}
                    {s.status === "pronto" ? ` · ${s.chunkCount} trechos` : ""}
                  </p>
                  <SourceStatus source={s} />
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Atualizar ${s.title}`}
                    title="Atualizar"
                    disabled={isPending(s)}
                    onClick={() => void refresh(s)}
                  >
                    <RefreshCw />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-destructive hover:bg-destructive-soft"
                    aria-label={`Excluir ${s.title}`}
                    onClick={() => setDeleting(s)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir esta fonte?</DialogTitle>
            <DialogDescription>
              “{deleting?.title}” e os trechos indexados dela são apagados. Isso não pode ser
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
