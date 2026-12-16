"use client";

import { cn } from "cn";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { FiMessageCircle as MessageCircle } from "react-icons/fi";
import { toast } from "sonner";
import { AttendantAvatar } from "@/components/attendant-avatar";
import { BackLink } from "@/components/back-link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ApiError, apiFetch, errorMessage } from "@/lib/api";
import { type AttendantDetail, STATUS_LABEL } from "@/lib/attendants";
import type { Provider } from "@/lib/providers";
import { AccessSection, type Owner } from "./access-section";
import {
  type Draft,
  draftFromDetail,
  errorsFromIssues,
  type FieldErrors,
  isDirty,
  rebaseDraft,
  SECTIONS,
  type SectionId,
  sectionOfPath,
  toPayload,
  validateDraft,
} from "./draft";
import { InboxesSection } from "./inboxes-section";
import { KnowledgeSection } from "./knowledge-section";
import { ModelSection } from "./model-section";
import { MultimodalSection } from "./multimodal-section";
import { PromptSection } from "./prompt-section";
import { SafetySection } from "./safety-section";
import { fieldId } from "./shared";
import { ToolsSection } from "./tools-section";
import { useUnsavedGuard } from "./use-unsaved-guard";
import { VersionsSection } from "./versions-section";

const isSection = (v: string): v is SectionId => SECTIONS.some((s) => s.id === v);

/**
 * Editor do atendente: menu de seções + uma seção por vez, um único "Salvar" (grava uma
 * versão nova) e aviso de alterações não salvas. Erros de validação (do cliente ou o 400 da
 * API) aparecem no campo, pelo caminho em pontos.
 */
export function AttendantEditor({
  initial,
  providers,
  owner,
}: {
  initial: AttendantDetail;
  providers: Provider[];
  owner: Owner;
}) {
  const [saved, setSaved] = useState<Draft>(() => draftFromDetail(initial));
  const [draft, setDraft] = useState<Draft>(() => draftFromDetail(initial));
  const [version, setVersion] = useState(initial.version);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [section, setSection] = useState<SectionId>("prompt");
  const [saving, setSaving] = useState(false);
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const dirty = isDirty(draft, saved);
  const guard = useUnsavedGuard(dirty);

  // Seção pelo #hash (recarregar a página volta para a mesma seção).
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (isSection(hash)) setSection(hash);
  }, []);

  // No celular o menu é uma fileira rolável: mantém a seção ativa à vista.
  useEffect(() => {
    document
      .querySelector(`[data-section="${section}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [section]);

  function goTo(next: SectionId) {
    setSection(next);
    window.history.replaceState(null, "", `#${next}`);
  }

  // Depois de mostrar a seção com erro, foca o primeiro campo inválido.
  useEffect(() => {
    if (!focusPath) return;
    const el =
      document.getElementById(fieldId(focusPath)) ??
      document.getElementById(`${fieldId(focusPath)}-id`);
    el?.focus();
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    setFocusPath(null);
  }, [focusPath]);

  const update = useCallback((change: (d: Draft) => void, path?: string) => {
    setDraft((prev) => {
      const next = structuredClone(prev);
      change(next);
      return next;
    });
    if (path) {
      setErrors((prev) => {
        if (!(path in prev)) return prev;
        const { [path]: _removed, ...rest } = prev;
        return rest;
      });
    }
  }, []);

  function showErrors(next: FieldErrors) {
    setErrors(next);
    const first = Object.keys(next)[0];
    if (first) {
      goTo(sectionOfPath(first));
      setFocusPath(first);
    }
    toast.error("Confira os campos destacados.");
  }

  /**
   * Aplica a versão que a API devolveu. `sent` = rascunho enviado no "Salvar": o que foi
   * digitado depois do envio não se perde (o rascunho fica e continua com alterações).
   * Sem `sent` (restaurar), o rascunho vira a versão devolvida.
   */
  function apply(detail: AttendantDetail, sent?: Draft) {
    const next = draftFromDetail(detail);
    setSaved(next);
    setDraft((current) => (sent ? rebaseDraft(sent, current, next) : next));
    setVersion(detail.version);
    setErrors({});
  }

  async function save() {
    const sent = draft;
    const invalid = validateDraft(sent);
    if (Object.keys(invalid).length > 0) {
      showErrors(invalid);
      return;
    }
    setSaving(true);
    try {
      const payload = toPayload(sent);
      // Um FAQ apagado não pode ir no PUT (a API recusa com `faq_invalido`).
      if (payload.config.knowledge.faqIds.length > 0) {
        const known = new Set((await apiFetch<{ id: string }[]>("/api/faqs")).map((f) => f.id));
        payload.config.knowledge.faqIds = payload.config.knowledge.faqIds.filter((id) =>
          known.has(id),
        );
      }
      // Idem para uma ferramenta de conector apagada (`ferramenta_invalida`).
      if (payload.config.tools.connectorToolIds.length > 0) {
        const { tools } = await apiFetch<{ tools: { id: string }[] }>("/api/connectors/tools");
        const known = new Set(tools.map((t) => t.id));
        payload.config.tools.connectorToolIds = payload.config.tools.connectorToolIds.filter((id) =>
          known.has(id),
        );
      }
      const detail = await apiFetch<AttendantDetail>(`/api/attendants/${initial.id}`, {
        method: "PUT",
        body: payload,
      });
      apply(detail, sent);
      toast.success(`Versão ${detail.version.number} salva`);
    } catch (err) {
      const issues =
        err instanceof ApiError && err.status === 400
          ? (err.body as { issues?: unknown } | undefined)?.issues
          : undefined;
      if (Array.isArray(issues) && issues.length > 0) {
        showErrors(
          errorsFromIssues(
            issues.filter(
              (i): i is { path: string } =>
                typeof i === "object" && i !== null && typeof i.path === "string",
            ),
          ),
        );
      } else {
        toast.error(errorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  }

  const sectionsWithErrors = new Set(Object.keys(errors).map(sectionOfPath));
  const props = { draft, update, errors };

  return (
    <>
      <BackLink href="/atendentes" label="Atendentes IA" />
      <header className="mb-8 flex flex-wrap items-center gap-4">
        <AttendantAvatar
          name={saved.name}
          avatarUrl={saved.avatarUrl || null}
          className="size-14 text-title"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="large-title truncate">{saved.name}</h1>
          <div className="flex flex-wrap items-center gap-2 text-footnote text-muted-foreground">
            <Badge variant={saved.status === "active" ? "ok" : "secondary"}>
              {STATUS_LABEL[saved.status]}
            </Badge>
            <span>Versão {version.number}</span>
          </div>
        </div>
        {/* Janela de teste: conversa com a versão salva (com alterações, o aviso de sair pergunta). */}
        <Link
          href={`/atendentes/${initial.id}/testar`}
          title="Conversar com a versão salva deste atendente"
          className={buttonVariants({ variant: "outline" })}
        >
          <MessageCircle data-icon="inline-start" />
          Testar
        </Link>
      </header>

      <div className="grid gap-6 pb-24 lg:grid-cols-[12rem_minmax(0,1fr)] lg:gap-10">
        <nav
          aria-label="Seções do atendente"
          className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1 lg:sticky lg:top-12 lg:mx-0 lg:flex-col lg:gap-0.5 lg:self-start lg:overflow-visible lg:rounded-(--radius-card) lg:bg-card lg:p-2 lg:shadow-(--surface-shadow)"
        >
          {SECTIONS.map((s) => {
            const active = s.id === section;
            return (
              <button
                key={s.id}
                type="button"
                data-section={s.id}
                aria-current={active ? "page" : undefined}
                onClick={() => goTo(s.id)}
                className={cn(
                  "relative flex h-9 shrink-0 items-center gap-2 rounded-full px-4 text-body whitespace-nowrap transition-colors outline-none focus-visible:ring-4 focus-visible:ring-ring/30 lg:px-3",
                  active
                    ? "bg-primary font-semibold text-primary-foreground"
                    : "bg-card text-foreground hover:bg-muted lg:bg-transparent",
                )}
              >
                {s.label}
                {sectionsWithErrors.has(s.id) ? (
                  <span
                    className={cn(
                      "ml-auto size-2 rounded-full",
                      active ? "bg-white" : "bg-destructive",
                    )}
                  >
                    <span className="sr-only"> (com erro)</span>
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="min-w-0">
          {section === "prompt" ? <PromptSection {...props} /> : null}
          {section === "ferramentas" ? <ToolsSection {...props} /> : null}
          {section === "conhecimento" ? <KnowledgeSection {...props} /> : null}
          {section === "caixas" ? (
            <InboxesSection attendantId={initial.id} attendantName={saved.name} />
          ) : null}
          {section === "modelo" ? <ModelSection {...props} providers={providers} /> : null}
          {section === "multimodal" ? <MultimodalSection {...props} /> : null}
          {section === "seguranca" ? <SafetySection {...props} /> : null}
          {section === "acesso" ? <AccessSection owner={owner} /> : null}
          {section === "versoes" ? (
            <VersionsSection
              attendantId={initial.id}
              currentVersion={version}
              owner={owner}
              providers={providers}
              dirty={dirty}
              onRestored={(detail) => apply(detail)}
            />
          ) : null}
        </div>
      </div>

      {/* Barra de salvar: flutua sobre o conteúdo (vidro), sempre ao alcance. */}
      <section
        aria-label="Salvar alterações"
        className="glass-strong fixed inset-x-4 bottom-24 z-30 mx-auto flex max-w-xl items-center gap-2 rounded-full p-1.5 pl-5 md:bottom-6 md:left-[calc(var(--sidebar-width)+1rem)]"
      >
        <p aria-live="polite" className="mr-auto min-w-0 truncate text-body">
          {dirty ? (
            <span className="inline-flex items-center gap-2 font-semibold">
              <span className="size-2 shrink-0 rounded-full bg-atencao" aria-hidden="true" />
              Alterações não salvas
            </span>
          ) : (
            <span className="text-muted-foreground">Tudo salvo · versão {version.number}</span>
          )}
        </p>
        {dirty ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setDraft(saved);
              setErrors({});
            }}
          >
            Descartar
          </Button>
        ) : null}
        <Button size="sm" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "Salvando…" : "Salvar"}
        </Button>
      </section>

      <Dialog open={guard.pendingHref !== null} onOpenChange={(open) => !open && guard.stay()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sair sem salvar?</DialogTitle>
            <DialogDescription>
              As alterações deste atendente ainda não foram salvas e serão perdidas.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={guard.stay}>
              Continuar editando
            </Button>
            <Button variant="destructive" onClick={guard.leave}>
              Sair sem salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
