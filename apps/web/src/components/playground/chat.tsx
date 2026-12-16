"use client";

import { cn } from "cn";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  FiArrowUp as ArrowUp,
  FiAlertCircle as CircleAlert,
  FiImage as ImagePlus,
  FiList as ListTree,
  FiRotateCcw as RotateCcw,
  FiSquare as Square,
  FiEdit as SquarePen,
  FiAlertTriangle as TriangleAlert,
  FiX as X,
} from "react-icons/fi";
import { toast } from "sonner";
import { AttendantAvatar } from "@/components/attendant-avatar";
import { BackLink } from "@/components/back-link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ApiError, errorMessage } from "@/lib/api";
import type { AttendantDetail, AttendantSummary } from "@/lib/attendants";
import {
  type AttachedImage,
  type ChatEntry,
  type ContactEntry,
  IMAGE_HISTORY_BUDGET,
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_MESSAGE,
  MAX_MESSAGE_CHARS,
  omittedImageIds,
  type ReplyEntry,
  streamPlayground,
  toApiMessages,
} from "@/lib/playground";
import type { Provider } from "@/lib/providers";
import { overrideOf, type PickerValue, PlaygroundModelPicker } from "./model-picker";
import { StepsPanel, type TurnInfo } from "./steps-panel";

let seq = 0;
const uid = () => `p${++seq}`;

const HANDOFF_REASONS: Record<string, string> = {
  pedido_do_atendente: "o atendente decidiu transferir",
  falha_do_modelo: "o modelo não respondeu",
  limite_de_passos: "passou do limite de passos",
  resposta_vazia: "o modelo não escreveu resposta",
};

const handoffReason = (reason: string) => HANDOFF_REASONS[reason] ?? reason.replaceAll("_", " ");

const STREAM_CUT = "A conexão caiu antes do fim da resposta.";
const STOPPED = "Você interrompeu a resposta.";

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function ContactBubble({ entry, omitted }: { entry: ContactEntry; omitted: Set<string> }) {
  const left = entry.images.filter((img) => omitted.has(img.id)).length;
  return (
    <li className="flex flex-col items-end gap-1 pl-10">
      {entry.images.length > 0 ? (
        <div className="flex flex-wrap justify-end gap-1.5">
          {entry.images.map((img) => (
            // biome-ignore lint/performance/noImgElement: data: URL local, sem next/image.
            <img
              key={img.id}
              src={img.url}
              alt={img.name}
              className={cn(
                "max-h-44 max-w-56 rounded-[18px] object-cover",
                omitted.has(img.id) && "opacity-45",
              )}
            />
          ))}
        </div>
      ) : null}
      {left > 0 ? (
        <p className="text-footnote text-muted-foreground">
          {left === 1 ? "imagem não enviada ao modelo" : `${left} imagens não enviadas ao modelo`}
        </p>
      ) : null}
      {entry.text ? (
        <p className="max-w-[min(32rem,100%)] rounded-[20px] rounded-br-[6px] bg-primary px-3.5 py-2 text-body leading-snug break-words whitespace-pre-wrap text-primary-foreground">
          {entry.text}
        </p>
      ) : null}
    </li>
  );
}

function ReplyBubble({ entry, attendant }: { entry: ReplyEntry; attendant: AttendantDetail }) {
  return (
    <li className="flex flex-col items-start gap-1.5 pr-10">
      <div className="flex max-w-full items-end gap-2">
        <AttendantAvatar
          name={attendant.name}
          avatarUrl={attendant.avatarUrl}
          className="size-7 text-[11px]"
        />
        {entry.text ? (
          <p className="max-w-[min(32rem,100%)] min-w-0 rounded-[20px] rounded-bl-[6px] bg-bubble-in px-3.5 py-2 text-body leading-snug break-words whitespace-pre-wrap">
            {entry.text}
          </p>
        ) : (
          <p className="py-1.5 text-footnote text-muted-foreground italic">
            Encerrou sem mandar mensagem.
          </p>
        )}
      </div>
      {entry.handoff || entry.close ? (
        <div className="flex flex-wrap items-center gap-1.5 pl-9">
          {entry.handoff ? (
            <>
              <Badge variant="atencao">passaria para humano</Badge>
              <span className="text-footnote text-muted-foreground">
                {handoffReason(entry.handoff.reason)}
              </span>
            </>
          ) : null}
          {entry.close ? <Badge variant="secondary">encerraria a conversa</Badge> : null}
        </div>
      ) : null}
    </li>
  );
}

function TypingBubble({ attendant }: { attendant: AttendantDetail }) {
  return (
    <li className="flex items-end gap-2" aria-label={`${attendant.name} está respondendo`}>
      <AttendantAvatar
        name={attendant.name}
        avatarUrl={attendant.avatarUrl}
        className="size-7 text-[11px]"
      />
      <span className="flex h-9 items-center gap-1 rounded-[20px] rounded-bl-[6px] bg-bubble-in px-3.5">
        {[0, 150, 300].map((delay) => (
          <span
            key={delay}
            className="size-2 animate-pulse rounded-full bg-muted-foreground/60"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      </span>
    </li>
  );
}

/**
 * Janela de teste: conversa só na memória da página (não é salva), com o histórico enviado a
 * cada turno, troca de modelo só para o teste, anexo de imagem e os passos de cada turno.
 */
export function Playground({
  attendant,
  attendants,
  providers,
}: {
  attendant: AttendantDetail;
  attendants: AttendantSummary[];
  providers: Provider[];
}) {
  const router = useRouter();
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [turns, setTurns] = useState<TurnInfo[]>([]);
  const [running, setRunning] = useState(false);
  const [notReady, setNotReady] = useState(false);
  const [picker, setPicker] = useState<PickerValue>({ providerId: "", model: "" });
  const [text, setText] = useState("");
  const [pending, setPending] = useState<AttachedImage[]>([]);
  const [stepsOpen, setStepsOpen] = useState(false);
  const abortRef = useRef<{ controller: AbortController; reason: "stop" | "reset" | null } | null>(
    null,
  );
  const turnCount = useRef(0);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Sair da página (ou trocar de atendente) corta o turno em andamento.
  useEffect(
    () => () => {
      if (abortRef.current) {
        abortRef.current.reason = "reset";
        abortRef.current.controller.abort();
      }
    },
    [],
  );

  // A conversa acompanha a mensagem mais nova.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rola quando a conversa muda.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [entries, running, notReady]);

  const configured = attendant.config.model;
  const attendantModel =
    configured.providerId && configured.model
      ? {
          providerName: providers.find((p) => p.id === configured.providerId)?.name ?? null,
          model: configured.model,
        }
      : null;

  async function runTurn(history: ChatEntry[], prompt: string) {
    const turnId = uid();
    const number = ++turnCount.current;
    const handle = { controller: new AbortController(), reason: null as "stop" | "reset" | null };
    abortRef.current = handle;
    setRunning(true);
    setNotReady(false);
    setTurns((ts) => [
      ...ts,
      {
        id: turnId,
        number,
        prompt,
        status: "running",
        steps: [],
        knowledge: null,
        usage: null,
        durationMs: null,
      },
    ]);
    const patchTurn = (change: (t: TurnInfo) => TurnInfo) =>
      setTurns((ts) => ts.map((t) => (t.id === turnId ? change(t) : t)));
    const addError = (message: string) =>
      setEntries((es) => [
        ...es,
        { kind: "error", id: uid(), turnId, message, retryable: true } as ChatEntry,
      ]);
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let failure: string | null = null;

    try {
      const { completed } = await streamPlayground(
        attendant.id,
        { messages: toApiMessages(history), override: overrideOf(picker) },
        {
          signal: handle.controller.signal,
          onEvent: (event) => {
            if (handle.controller.signal.aborted) return;
            if (event.type === "knowledge") {
              patchTurn((t) => ({ ...t, knowledge: event.knowledge }));
            } else if (event.type === "step") {
              patchTurn((t) => ({ ...t, steps: [...t.steps, event.step] }));
            } else if (event.type === "usage") {
              patchTurn((t) => ({ ...t, usage: event.usage }));
            } else if (event.type === "error") {
              failure = event.message;
            } else {
              setEntries((es) => [
                ...es,
                {
                  kind: "reply",
                  id: uid(),
                  turnId,
                  at: new Date().toISOString(),
                  ...event.reply,
                },
              ]);
            }
          },
        },
      );
      if (!completed) failure ??= STREAM_CUT;
      if (failure) addError(failure);
      patchTurn((t) => ({ ...t, status: failure ? "error" : "done", durationMs: elapsed() }));
    } catch (err) {
      if (handle.controller.signal.aborted) {
        patchTurn((t) => ({ ...t, status: "aborted", durationMs: elapsed() }));
        if (handle.reason === "stop") addError(STOPPED);
      } else if (err instanceof ApiError && err.status === 409) {
        // O turno nem começou: some do painel e o aviso explica o que falta.
        setTurns((ts) => ts.filter((t) => t.id !== turnId));
        turnCount.current--;
        setNotReady(true);
      } else {
        patchTurn((t) => ({ ...t, status: "error", durationMs: elapsed() }));
        addError(errorMessage(err));
      }
    } finally {
      if (abortRef.current === handle) {
        abortRef.current = null;
        setRunning(false);
      }
    }
  }

  function send() {
    const body = text.trim();
    if (running || modelIncomplete || (!body && pending.length === 0)) return;
    const entry: ContactEntry = {
      kind: "contact",
      id: uid(),
      text: body,
      at: new Date().toISOString(),
      images: pending,
    };
    const next = [...entries, entry];
    setEntries(next);
    setText("");
    setPending([]);
    void runTurn(next, body);
  }

  /** Refaz o último turno: tira a resposta e o erro dele e manda o mesmo histórico. */
  function retry(turnId: string) {
    if (running || modelIncomplete) return;
    const next = entries.filter((e) => e.kind === "contact" || e.turnId !== turnId);
    const lastContact = next.findLast((e) => e.kind === "contact");
    if (!lastContact) return;
    setEntries(next);
    void runTurn(next, lastContact.text);
  }

  function retryNotReady() {
    const lastContact = entries.findLast((e) => e.kind === "contact");
    if (!running && lastContact && entries.at(-1) === lastContact) {
      void runTurn(entries, lastContact.text);
    }
  }

  function stop() {
    if (!abortRef.current) return;
    abortRef.current.reason = "stop";
    abortRef.current.controller.abort();
  }

  function reset() {
    if (abortRef.current) {
      abortRef.current.reason = "reset";
      abortRef.current.controller.abort();
      abortRef.current = null;
    }
    setRunning(false);
    setEntries([]);
    setTurns([]);
    setNotReady(false);
    setText("");
    setPending([]);
    turnCount.current = 0;
    inputRef.current?.focus();
  }

  async function addFiles(files: FileList | null) {
    if (!files) return;
    const added: AttachedImage[] = [];
    let total = pending.reduce((n, img) => n + img.url.length, 0);
    for (const file of Array.from(files)) {
      if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
        toast.error(`“${file.name}” não é PNG, JPEG, GIF ou WebP.`);
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        toast.error(`“${file.name}” passa de 5 MB.`);
        continue;
      }
      if (pending.length + added.length >= MAX_IMAGES_PER_MESSAGE) {
        toast.error(`Até ${MAX_IMAGES_PER_MESSAGE} imagens por mensagem.`);
        break;
      }
      try {
        const url = await readAsDataUrl(file);
        // Todas as imagens de uma mensagem cabem juntas no corpo da API (vão sempre ao modelo).
        if (total + url.length > IMAGE_HISTORY_BUDGET) {
          toast.error(
            `“${file.name}” não cabe nesta mensagem: as imagens juntas passariam de 12 MB. Mande em outra mensagem.`,
          );
          continue;
        }
        total += url.length;
        added.push({ id: uid(), url, mediaType: file.type, name: file.name });
      } catch {
        toast.error(`Não deu para ler “${file.name}”.`);
      }
    }
    if (added.length) setPending((p) => [...p, ...added].slice(0, MAX_IMAGES_PER_MESSAGE));
  }

  const lastError = entries.findLast((e) => e.kind === "error");
  const lastErrorIsLatest = lastError !== undefined && entries.at(-1) === lastError;
  /** Provedor do teste escolhido sem o modelo: não manda (seria o modelo do atendente). */
  const modelIncomplete = picker.providerId !== "" && picker.model === "";
  const canSend = !running && !modelIncomplete && (text.trim() !== "" || pending.length > 0);
  const omitted = omittedImageIds(entries);
  const steps = <StepsPanel turns={turns} />;

  return (
    <>
      <BackLink href={`/atendentes/${attendant.id}`} label={attendant.name} />
      <header className="mb-5 flex flex-wrap items-center gap-4">
        <AttendantAvatar
          name={attendant.name}
          avatarUrl={attendant.avatarUrl}
          className="size-14 text-title"
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <h1 className="large-title truncate">Testar {attendant.name}</h1>
          <p className="text-headline text-muted-foreground">
            Converse como um cliente. Nada aqui é salvo.
          </p>
        </div>
      </header>

      <div
        role="toolbar"
        aria-label="Opções do teste"
        className="mb-4 flex flex-wrap items-center gap-2"
      >
        <NativeSelect
          size="sm"
          aria-label="Atendente"
          className="w-auto min-w-0 flex-1 sm:max-w-52"
          value={attendant.id}
          onChange={(e) => router.push(`/atendentes/${e.target.value}/testar`)}
        >
          {attendants.map((a) => (
            <NativeSelectOption key={a.id} value={a.id}>
              {a.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <PlaygroundModelPicker
          providers={providers}
          attendantModel={attendantModel}
          value={picker}
          onChange={setPicker}
          disabled={running}
        />
        <div className="ml-auto flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            className="lg:hidden"
            onClick={() => setStepsOpen(true)}
          >
            <ListTree data-icon="inline-start" />
            Passos
          </Button>
          <Button variant="secondary" size="sm" onClick={reset}>
            <SquarePen data-icon="inline-start" />
            Nova conversa
          </Button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <section
          aria-label="Chat"
          className="relative flex h-[calc(100dvh-24rem)] min-h-[26rem] flex-col overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow) md:h-[calc(100dvh-20rem)]"
        >
          <div
            ref={logRef}
            role="log"
            aria-label="Conversa"
            aria-live="polite"
            className="flex-1 overflow-y-auto px-4 pt-5 pb-28"
          >
            {entries.length === 0 && !running ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                <AttendantAvatar
                  name={attendant.name}
                  avatarUrl={attendant.avatarUrl}
                  className="size-16 text-title"
                />
                <div className="space-y-1">
                  <p className="text-title font-semibold tracking-tight">Em que posso ajudar?</p>
                  <p className="max-w-xs text-body text-muted-foreground">
                    Mande uma mensagem para ver como {attendant.name} responde.
                  </p>
                </div>
              </div>
            ) : (
              <ul className="flex flex-col gap-2.5">
                {entries.map((e) =>
                  e.kind === "contact" ? (
                    <ContactBubble key={e.id} entry={e} omitted={omitted} />
                  ) : e.kind === "reply" ? (
                    <ReplyBubble key={e.id} entry={e} attendant={attendant} />
                  ) : (
                    <li
                      key={e.id}
                      className="mr-10 ml-9 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-(--radius-row) bg-destructive-soft px-3.5 py-2.5 text-body"
                    >
                      <CircleAlert
                        className="size-4 shrink-0 text-destructive"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 text-destructive-strong">{e.message}</span>
                      {e.retryable && e === lastError && lastErrorIsLatest ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={running}
                          onClick={() => retry(e.turnId)}
                        >
                          <RotateCcw data-icon="inline-start" />
                          Tentar de novo
                        </Button>
                      ) : null}
                    </li>
                  ),
                )}
                {running ? <TypingBubble attendant={attendant} /> : null}
              </ul>
            )}

            {notReady ? (
              <div
                role="alert"
                className="mx-auto mt-4 flex max-w-md items-start gap-3 rounded-(--radius-row) bg-atencao-soft p-4 text-body"
              >
                <TriangleAlert className="mt-0.5 size-5 shrink-0 text-atencao" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-semibold">Este atendente ainda não tem modelo</p>
                  <p className="text-muted-foreground">
                    Escolha o provedor e o modelo no editor, ou um modelo só para este teste nas
                    opções acima.
                  </p>
                  <div className="flex flex-wrap gap-2 pt-2">
                    <Link
                      href={`/atendentes/${attendant.id}#modelo`}
                      className={buttonVariants({ size: "sm" })}
                    >
                      Escolher modelo
                    </Link>
                    {overrideOf(picker) ? (
                      <Button variant="secondary" size="sm" onClick={retryNotReady}>
                        Testar com o modelo escolhido
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* Campo de mensagem: cápsula de vidro flutuando sobre a conversa. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 p-3">
            {pending.length > 0 ? (
              <div className="pointer-events-auto mb-2 flex flex-wrap gap-2 px-1">
                {pending.map((img) => (
                  <div key={img.id} className="relative">
                    {/* biome-ignore lint/performance/noImgElement: data: URL local. */}
                    <img
                      src={img.url}
                      alt={img.name}
                      className="size-16 rounded-[14px] object-cover shadow-(--surface-shadow)"
                    />
                    <button
                      type="button"
                      aria-label={`Remover ${img.name}`}
                      onClick={() => setPending((p) => p.filter((x) => x.id !== img.id))}
                      className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-foreground/80 text-background"
                    >
                      <X className="size-3" strokeWidth={3} />
                    </button>
                  </div>
                ))}
                {!attendant.config.multimodal.images ? (
                  <p className="basis-full text-footnote text-muted-foreground">
                    Imagens estão desligadas neste atendente (seção Multimodal): o modelo não vai
                    vê-las.
                  </p>
                ) : null}
              </div>
            ) : null}
            {modelIncomplete ? (
              <p
                role="status"
                className="pointer-events-auto mb-2 px-2 text-footnote text-atencao-strong"
              >
                Escolha o modelo do teste nas opções acima para enviar.
              </p>
            ) : null}
            <form
              className="glass pointer-events-auto flex items-end gap-1.5 rounded-[24px] p-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <input
                ref={fileRef}
                type="file"
                accept={IMAGE_TYPES.join(",")}
                multiple
                hidden
                onChange={(e) => {
                  void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Anexar imagem"
                title="Anexar imagem (PNG, JPEG, GIF ou WebP até 5 MB)"
                className="shrink-0"
                disabled={pending.length >= MAX_IMAGES_PER_MESSAGE}
                onClick={() => fileRef.current?.click()}
              >
                <ImagePlus className="size-5" />
              </Button>
              <textarea
                ref={inputRef}
                aria-label="Mensagem"
                maxLength={MAX_MESSAGE_CHARS}
                rows={1}
                placeholder="Mensagem"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
                className="field-sizing-content max-h-36 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-[17px] leading-snug outline-none placeholder:text-muted-foreground md:text-[15px]"
              />
              {running ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="secondary"
                  aria-label="Parar"
                  className="shrink-0"
                  onClick={stop}
                >
                  <Square className="size-3.5 fill-current" />
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="icon-sm"
                  aria-label="Enviar"
                  className={cn("shrink-0", !canSend && "shadow-none")}
                  disabled={!canSend}
                >
                  <ArrowUp className="size-4.5" strokeWidth={2.6} />
                </Button>
              )}
            </form>
          </div>
        </section>

        <aside
          aria-label="Passos do atendente"
          className="hidden min-h-0 lg:flex lg:h-[calc(100dvh-20rem)] lg:min-h-[26rem] lg:flex-col"
        >
          <h2 className="section-label mb-2 px-1!">Passos</h2>
          <div className="min-h-0 flex-1 overflow-y-auto pb-1">{steps}</div>
        </aside>
      </div>

      <Sheet open={stepsOpen} onOpenChange={setStepsOpen}>
        <SheetContent
          side="bottom"
          className="glass-strong max-h-[85dvh] gap-0 rounded-t-(--radius-sheet) border-0 bg-transparent pb-6 lg:hidden"
        >
          <SheetHeader className="px-5 pt-5">
            <SheetTitle className="text-headline font-semibold">Passos do atendente</SheetTitle>
          </SheetHeader>
          <div className="overflow-y-auto px-4">{steps}</div>
        </SheetContent>
      </Sheet>
    </>
  );
}
