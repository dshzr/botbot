"use client";

import { cn } from "cn";
import type * as React from "react";

type Option<T extends string> = {
  value: T;
  label?: React.ReactNode;
  icon?: React.ReactNode;
  /** Nome acessível (obrigatório quando a opção só tem ícone). */
  ariaLabel?: string;
};

/**
 * Controle segmentado do iOS (radiogroup): trilho cinza em cápsula, opção ativa branca
 * (escuro `#636366`) com sombra. Setas mudam a opção, como um grupo de rádio.
 */
function Segmented<T extends string>({
  value,
  onValueChange,
  options,
  className,
  size = "default",
  ...props
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: readonly Option<T>[];
  size?: "default" | "sm";
} & Omit<React.ComponentProps<"div">, "onChange">) {
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const delta =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!delta) return;
    event.preventDefault();
    const index = options.findIndex((o) => o.value === value);
    const next = options[(index + delta + options.length) % options.length];
    if (!next) return;
    onValueChange(next.value);
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]");
    buttons[options.indexOf(next)]?.focus();
  }

  return (
    <div
      role="radiogroup"
      data-slot="segmented"
      onKeyDown={onKeyDown}
      className={cn("inline-flex rounded-full bg-muted p-[3px]", className)}
      {...props}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            aria-label={o.ariaLabel}
            title={o.ariaLabel}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onValueChange(o.value)}
            className={cn(
              "inline-flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-footnote whitespace-nowrap transition-all outline-none focus-visible:ring-4 focus-visible:ring-ring/30 [&_svg]:size-4 [&_svg]:shrink-0",
              size === "sm" ? "h-7" : "h-8",
              active
                ? "bg-white font-semibold text-foreground shadow-[0_3px_8px_rgb(0_0_0/0.12)] dark:bg-[#636366]"
                : "text-foreground/80 hover:text-foreground",
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export { Segmented };
