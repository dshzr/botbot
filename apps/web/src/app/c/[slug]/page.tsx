import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChatMount } from "./chat-mount";

// Página pública de uma caixa (`/c/<slug>`): fora do grupo `(app)`, sem login e sem o cookie do
// painel. Os dados vêm da API no servidor; a conversa é o `page.js` da API (mesmo código do
// widget), em tela cheia dentro de `#botbot-chat` (montado por `ChatMount` depois da hidratação).

const API_URL = (process.env.API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
/**
 * De onde o navegador baixa o script e fala com a API. Produção: a mesma origem (o proxy manda
 * `/api/*` para a API) ou `PUBLIC_API_URL`; dev: a API direto (o WebSocket não passa pela
 * reescrita do Next).
 */
const BROWSER_API_URL = (
  process.env.PUBLIC_API_URL || (process.env.NODE_ENV === "production" ? "" : API_URL)
).replace(/\/+$/, "");

type PublicPage = {
  publicKey: string;
  title: string | null;
  description: string | null;
  color: string | null;
};

const SLUG = /^[a-z0-9-]{1,64}$/;

async function loadPage(slug: string): Promise<PublicPage | null> {
  if (!SLUG.test(slug)) return null;
  const res = await fetch(`${API_URL}/api/public/page/${encodeURIComponent(slug)}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GET /api/public/page → ${res.status}`);
  return (await res.json()) as PublicPage;
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await loadPage((await params).slug);
  return {
    title: page?.title ?? "Atendimento",
    ...(page?.description ? { description: page.description } : {}),
    robots: { index: false },
  };
}

export default async function PublicChatPage({ params }: Props) {
  const page = await loadPage((await params).slug);
  if (!page) notFound();
  const color = page.color && /^#[0-9a-f]{6}$/i.test(page.color) ? page.color : null;
  return (
    <div className="flex h-dvh flex-col bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <header
        className="shrink-0 border-b border-border/70 px-5 py-3.5"
        style={color ? { borderTop: `4px solid ${color}` } : undefined}
      >
        <div className="mx-auto w-full max-w-3xl">
          <h1 className="truncate text-headline font-semibold">{page.title ?? "Atendimento"}</h1>
          {page.description ? (
            <p className="line-clamp-2 text-footnote text-muted-foreground">{page.description}</p>
          ) : null}
        </div>
      </header>
      <main className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
        <ChatMount src={`${BROWSER_API_URL}/api/public/page.js`} publicKey={page.publicKey} />
      </main>
    </div>
  );
}
