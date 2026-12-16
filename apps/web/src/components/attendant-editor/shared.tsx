"use client";

import { cn } from "cn";
import { type ReactNode, useState } from "react";
import { FiCheck as Check, FiPlus as Plus, FiX as X } from "react-icons/fi";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { Draft, FieldErrors } from "./draft";

/** O que toda seção recebe do editor. */
export type SectionProps = {
  draft: Draft;
  /** Altera o rascunho (cópia mutável); `path` limpa o erro daquele campo. */
  update: (change: (draft: Draft) => void, path?: string) => void;
  errors: FieldErrors;
};

/** `model.maxOutputTokens` → `campo-model-maxOutputTokens` (id do elemento do campo). */
export function fieldId(path: string): string {
  return `campo-${path.replaceAll(".", "-")}`;
}

/** Título 22px da seção + texto de apoio. */
export function SectionHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="mb-6 space-y-1">
      <h2 className="text-title font-semibold tracking-tight">{title}</h2>
      {children ? <p className="text-body text-muted-foreground">{children}</p> : null}
    </header>
  );
}

/** Grupo de formulário: rótulo 13px fora do cartão, campos dentro, nota opcional embaixo. */
export function Group({
  label,
  footer,
  children,
  className,
}: {
  label?: string;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className="space-y-2">
      {label ? <h3 className="section-label">{label}</h3> : null}
      <div
        className={cn(
          "space-y-5 rounded-(--radius-card) bg-card p-5 shadow-(--surface-shadow)",
          className,
        )}
      >
        {children}
      </div>
      {footer ? <p className="px-5 text-footnote text-muted-foreground">{footer}</p> : null}
    </section>
  );
}

/** Lista agrupada (linhas separadas por divisória), para interruptores e escolhas. */
export function ListGroup({
  label,
  footer,
  children,
}: {
  label?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      {label ? <h3 className="section-label">{label}</h3> : null}
      <div className="divide-y divide-border/70 overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow)">
        {children}
      </div>
      {footer ? <p className="px-5 text-footnote text-muted-foreground">{footer}</p> : null}
    </section>
  );
}

/** Linha com título, descrição e interruptor à direita (estilo Ajustes). */
export function ToggleRow({
  id,
  title,
  description,
  icon,
  checked,
  onCheckedChange,
  disabled,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-4 px-5 py-3.5">
      {icon ? (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-primary text-primary-foreground [&_svg]:size-[18px]">
          {icon}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-headline font-medium">
          {title}
        </label>
        {description ? (
          <p id={`${id}-desc`} className="text-footnote text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-describedby={description ? `${id}-desc` : undefined}
      />
    </div>
  );
}

/** Campo com rótulo, descrição e erro (o erro vem do mapa por caminho). */
export function FormField({
  path,
  label,
  description,
  error,
  children,
}: {
  path: string;
  label: string;
  description?: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={fieldId(path)} className="text-body font-medium text-foreground">
        {label}
      </FieldLabel>
      {children}
      {description && !error ? <FieldDescription>{description}</FieldDescription> : null}
      {error ? <FieldError id={`${fieldId(path)}-erro`}>{error}</FieldError> : null}
    </Field>
  );
}

/** Opções em linhas de rádio do iOS: selecionada com anel azul e ✓. */
export function ChoiceList<T extends string>({
  label,
  value,
  onValueChange,
  options,
}: {
  label: string;
  value: T;
  onValueChange: (value: T) => void;
  options: readonly { value: T; title: string; description?: string }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-2 sm:grid-cols-2">
      {options.map((o) => {
        const active = o.value === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: linha de opção com role radio (estilo iOS).
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onValueChange(o.value)}
            className={cn(
              "flex items-start gap-3 rounded-(--radius-row) p-4 text-left transition-all outline-none focus-visible:ring-4 focus-visible:ring-ring/30",
              active ? "bg-card ring-2 ring-primary" : "bg-card/70 hover:bg-card",
            )}
          >
            <span
              className={cn(
                "mt-0.5 flex size-[22px] shrink-0 items-center justify-center rounded-full border-[1.5px]",
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-[rgb(60_60_67/0.3)] dark:border-[rgb(235_235_245/0.3)]",
              )}
            >
              {active ? <Check className="size-3.5" strokeWidth={3} /> : null}
            </span>
            <span className="min-w-0">
              <span className="block text-body font-semibold">{o.title}</span>
              {o.description ? (
                <span className="block text-footnote text-muted-foreground">{o.description}</span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Lista de textos curtos em cápsulas: Enter (ou vírgula) adiciona, × remove. */
export function TagsInput({
  id,
  values,
  onChange,
  placeholder,
  invalid,
  label,
  disabled,
}: {
  id: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** Nome curto do que se adiciona (para os botões: "Remover <item>"). */
  label: string;
}) {
  const [text, setText] = useState("");

  function add() {
    const item = text.trim();
    if (!item) return;
    if (!values.includes(item)) onChange([...values, item]);
    setText("");
  }

  return (
    <div className="space-y-2.5">
      {values.length > 0 ? (
        <ul aria-label={label} className="flex flex-wrap gap-1.5">
          {values.map((v, i) => (
            <li
              key={v}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-info-soft pr-1 pl-3 text-body text-primary"
            >
              {v}
              <button
                type="button"
                aria-label={`Remover ${v}`}
                disabled={disabled}
                onClick={() => onChange(values.filter((_, j) => j !== i))}
                className="flex size-6 items-center justify-center rounded-full outline-none hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
              >
                <X className="size-3.5" strokeWidth={2.4} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <Input
          id={id}
          value={text}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={invalid ? true : undefined}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add();
            }
          }}
          onBlur={add}
        />
        <button
          type="button"
          aria-label={`Adicionar ${label.toLocaleLowerCase("pt-BR")}`}
          onClick={add}
          disabled={disabled || !text.trim()}
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-primary transition-opacity outline-none focus-visible:ring-4 focus-visible:ring-ring/30 disabled:opacity-40"
        >
          <Plus className="size-4" strokeWidth={2.4} />
        </button>
      </div>
    </div>
  );
}
