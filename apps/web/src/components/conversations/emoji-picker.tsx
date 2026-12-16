"use client";

import { useEffect, useRef, useState } from "react";
import { FiSmile as Smile } from "react-icons/fi";
import { Button } from "@/components/ui/button";

const EMOJIS = [
  "😀",
  "😄",
  "😊",
  "🙂",
  "😉",
  "😍",
  "🥰",
  "😘",
  "😅",
  "😂",
  "🤔",
  "😮",
  "😢",
  "😭",
  "😡",
  "🙏",
  "👍",
  "👎",
  "👏",
  "🙌",
  "👋",
  "🤝",
  "💪",
  "✌️",
  "❤️",
  "💙",
  "💚",
  "🔥",
  "⭐",
  "✨",
  "🎉",
  "🎁",
  "✅",
  "❌",
  "⚠️",
  "⏰",
  "📦",
  "🚚",
  "💳",
  "💰",
];

/**
 * Botão de emoji com uma grade simples (sem biblioteca). Fecha no Escape, no clique fora ou ao
 * escolher; quem usa insere o emoji onde está o cursor.
 */
export function EmojiPicker({
  onPick,
  disabled,
}: {
  onPick: (emoji: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative shrink-0">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Emoji"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <Smile className="size-5" />
      </Button>
      {open ? (
        <fieldset className="glass-strong absolute bottom-11 left-0 z-20 grid w-[17.5rem] grid-cols-8 gap-0.5 rounded-(--radius-card) p-2 shadow-(--surface-shadow)">
          <legend className="sr-only">Escolha um emoji</legend>
          {EMOJIS.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => {
                onPick(e);
                setOpen(false);
              }}
              className="flex size-8 items-center justify-center rounded-[8px] text-[20px] outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              {e}
            </button>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
}
