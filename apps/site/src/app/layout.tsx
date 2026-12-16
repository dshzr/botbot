import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { themeScript } from "@/components/theme-toggle";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

const title = "Botbot · Atendentes de IA de código aberto";
const description =
  "Atendentes de IA que respondem seus clientes no WhatsApp e no site, aprendem com o seu FAQ e passam para a equipe quando precisa. Código aberto, no seu servidor.";

export const metadata: Metadata = {
  title,
  description,
  openGraph: { title, description, type: "website", locale: "pt_BR" },
  twitter: { card: "summary_large_image", title, description },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={inter.variable} suppressHydrationWarning>
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: script fixo do tema, sem dado de fora */}
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body
        className="min-h-screen bg-ink text-white"
        style={{ fontFamily: "var(--font-inter), var(--font-sans)" }}
      >
        {children}
      </body>
    </html>
  );
}
