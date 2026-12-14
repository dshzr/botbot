import type { Metadata } from "next";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getTema } from "@/lib/server-api";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Botbot", template: "%s · Botbot" },
  description: "Painel de atendentes de IA",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // O cookie `tema` vira `data-tema` já no HTML do servidor: o tema não pisca ao carregar.
  const tema = await getTema();
  return (
    <html lang="pt-BR" data-tema={tema === "sistema" ? undefined : tema} className="h-full">
      <body className="min-h-full bg-background text-foreground">
        <TooltipProvider>
          {children}
          <Toaster />
        </TooltipProvider>
      </body>
    </html>
  );
}
