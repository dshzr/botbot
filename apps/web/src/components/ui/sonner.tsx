"use client";

import { useSyncExternalStore } from "react";
import {
  FiCheckCircle as CircleCheckIcon,
  FiInfo as InfoIcon,
  FiLoader as Loader2Icon,
  FiXOctagon as OctagonXIcon,
  FiAlertTriangle as TriangleAlertIcon,
} from "react-icons/fi";
import { Toaster as Sonner, type ToasterProps } from "sonner";

// Tema do app: `data-tema` no <html> (claro/escuro) ou, sem ele, o do sistema.
function subscribeTema(onChange: () => void) {
  const obs = new MutationObserver(onChange);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-tema"] });
  return () => obs.disconnect();
}

function temaDoApp(): ToasterProps["theme"] {
  const t = document.documentElement.dataset.tema;
  return t === "escuro" ? "dark" : t === "claro" ? "light" : "system";
}

// Toast de vidro (iOS 27): segue o `data-tema` do app (ou o sistema), no topo, raio 22px, ícones coloridos.
const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useSyncExternalStore(subscribeTema, temaDoApp, () => "system" as const);
  return (
    <Sonner
      theme={theme}
      position="top-center"
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4 text-ok" />,
        info: <InfoIcon className="size-4 text-primary" />,
        warning: <TriangleAlertIcon className="size-4 text-atencao" />,
        error: <OctagonXIcon className="size-4 text-destructive" />,
        loading: <Loader2Icon className="size-4 animate-spin text-muted-foreground" />,
      }}
      style={
        {
          "--normal-bg": "var(--glass-strong)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--glass-edge)",
          "--border-radius": "var(--radius-card)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast backdrop-blur-[40px] shadow-(--glass-shadow)! text-[15px]!",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
