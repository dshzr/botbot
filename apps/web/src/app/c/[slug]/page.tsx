import type { Metadata } from "next";
import { notFound } from "next/navigation";

// Página pública de uma caixa (`/c/<slug>`): fora do grupo `(app)`, sem login e sem o cookie do
// painel. Os dados vêm da API no servidor; a conversa é o `page.js` da API (mesmo código do
// widget), em tela cheia dentro de `#botbot-chat`.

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
  return (
    <div className="flex h-svh flex-col">
      <header className="border-b px-5 py-4">
        <h1 className="text-lg font-semibold">{page.title ?? "Atendimento"}</h1>
        {page.description ? (
          <p className="text-sm text-muted-foreground">{page.description}</p>
        ) : null}
      </header>
      <div id="botbot-chat" className="min-h-0 flex-1" />
      <script
        async
        src={`${BROWSER_API_URL}/api/public/page.js`}
        data-botbot-inbox={page.publicKey}
      />
    </div>
  );
}
