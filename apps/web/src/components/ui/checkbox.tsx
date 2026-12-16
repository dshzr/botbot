"use client";

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { cn } from "cn";
import { FiCheck as CheckIcon, FiMinus as MinusIcon } from "react-icons/fi";

/** Marcador redondo do iOS (seleção em listas): círculo vazio → azul preenchido com ✓. */
function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer flex size-[22px] shrink-0 cursor-pointer items-center justify-center rounded-full border-[1.5px] border-[rgb(60_60_67/0.3)] bg-transparent text-primary-foreground transition-colors outline-none focus-visible:ring-4 focus-visible:ring-ring/30 data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 dark:border-[rgb(235_235_245/0.3)]",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="flex items-center justify-center data-unchecked:hidden"
        render={(indicatorProps, state) => (
          <span {...indicatorProps}>
            {state.indeterminate ? (
              <MinusIcon className="size-3.5" strokeWidth={3} />
            ) : (
              <CheckIcon className="size-3.5" strokeWidth={3} />
            )}
          </span>
        )}
      />
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
