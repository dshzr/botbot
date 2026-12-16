"use client";

import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";

export type PickerItem = {
  key: string;
  title: string;
  description?: string;
  /** Selo à direita (ex.: "Desligada"). */
  badge?: string;
  disabled?: boolean;
};

/**
 * Lista de ferramentas com caixas de marcar, em grupos (um por conector). Usada no formulário
 * MCP (quais ficam disponíveis) e no editor do atendente (quais ele usa).
 */
export function ToolPicker({
  groups,
  selected,
  onToggle,
  disabled,
  idPrefix,
}: {
  groups: readonly { label: string; items: readonly PickerItem[] }[];
  selected: readonly string[];
  onToggle: (key: string, on: boolean) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.label} className="space-y-2">
          <h4 className="section-label">{g.label}</h4>
          <ul
            aria-label={g.label}
            className="divide-y divide-border/70 overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow)"
          >
            {g.items.map((item) => {
              const id = `${idPrefix}-${item.key}`;
              return (
                <li key={item.key}>
                  <label htmlFor={id} className="flex cursor-pointer items-start gap-4 px-5 py-3.5">
                    <Checkbox
                      id={id}
                      className="mt-0.5"
                      checked={selected.includes(item.key)}
                      disabled={disabled || item.disabled}
                      onCheckedChange={(on) => onToggle(item.key, on)}
                      aria-label={item.title}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-mono text-body font-medium break-all">
                        {item.title}
                      </span>
                      {item.description ? (
                        <span className="line-clamp-2 block text-footnote text-muted-foreground">
                          {item.description}
                        </span>
                      ) : null}
                    </span>
                    {item.badge ? <Badge variant="secondary">{item.badge}</Badge> : null}
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
