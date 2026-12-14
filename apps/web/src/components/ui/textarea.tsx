import { cn } from "cn";
import type * as React from "react";

/** Campo de texto longo preenchido (mesmo visual do Input): sem borda, `rounded-xl`. */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-24 w-full rounded-xl border border-transparent bg-input px-3 py-2.5 text-[17px] leading-relaxed transition-colors outline-none placeholder:text-muted-foreground focus-visible:ring-4 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-[15px]",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
