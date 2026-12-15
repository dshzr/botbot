"use client";

import type { QuickReply } from "@/lib/conversations";
import { cn } from "@/lib/utils";

/** Respostas cujo atalho (ou título) começa com o que vem depois da `/`. */
export function matchQuickReplies(items: readonly QuickReply[], query: string): QuickReply[] {
  const q = query.toLocaleLowerCase("pt-BR");
  return items.filter(
    (r) => r.shortcut.startsWith(q) || r.title.toLocaleLowerCase("pt-BR").startsWith(q),
  );
}

/**
 * Lista das respostas rápidas acima do campo de mensagem (aberta ao digitar `/`). As setas e o
 * Enter ficam no campo de texto (que mantém o foco); o clique também escolhe.
 */
export function QuickReplyMenu({
  id,
  items,
  active,
  onPick,
  onHover,
}: {
  id: string;
  items: readonly QuickReply[];
  active: number;
  onPick: (reply: QuickReply) => void;
  onHover: (index: number) => void;
}) {
  return (
    <div className="glass-strong pointer-events-auto mb-2 max-h-64 overflow-y-auto rounded-(--radius-card) p-1.5 shadow-(--surface-shadow)">
      {items.length === 0 ? (
        <p className="px-3 py-2 text-footnote text-muted-foreground">
          Nenhuma resposta rápida com esse atalho.
        </p>
      ) : (
        <div id={id} role="listbox" aria-label="Respostas rápidas">
          {items.map((r, i) => (
            <div
              key={r.id}
              id={`${id}-${r.id}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHover(i)}
              onClick={() => onPick(r)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onPick(r);
              }}
              className={cn(
                "cursor-pointer rounded-(--radius-row) px-3 py-2",
                i === active && "bg-sidebar-accent",
              )}
            >
              <span className="flex items-baseline gap-2">
                <span className="font-mono text-footnote text-primary">/{r.shortcut}</span>
                <span className="text-body font-medium">{r.title}</span>
              </span>
              <span className="block truncate text-footnote text-muted-foreground">{r.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
