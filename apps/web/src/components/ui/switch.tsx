"use client";

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";

/** Interruptor do iOS: trilho 51×31, verde quando ligado, botão branco com sombra. */
function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "relative inline-flex h-[31px] w-[51px] shrink-0 cursor-pointer items-center rounded-full bg-[rgb(120_120_128/0.16)] p-[2px] transition-colors duration-200 outline-none focus-visible:ring-4 focus-visible:ring-ring/30 data-checked:bg-ok data-disabled:cursor-not-allowed data-disabled:opacity-50 dark:bg-[rgb(120_120_128/0.32)] dark:data-checked:bg-ok",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="block size-[27px] rounded-full bg-white shadow-[0_3px_8px_rgb(0_0_0/0.15),0_1px_1px_rgb(0_0_0/0.16)] transition-transform duration-200 data-checked:translate-x-5"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
