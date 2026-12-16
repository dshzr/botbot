import type { ReactNode } from "react";
import {
  FiArrowRight as ArrowRight,
  FiBookOpen as BookOpenText,
  FiCalendar as CalendarClock,
  FiDatabase as DatabaseBackup,
  FiFileText as FileText,
  FiUserCheck as Hand,
  FiClock as History,
  FiImage as Image,
  FiInbox as Inbox,
  FiKey as KeyRound,
  FiMessageCircle as MessageCircle,
  FiMessageSquare as MessageSquareText,
  FiLink as Plug,
  FiServer as ServerCog,
  FiShield as ShieldCheck,
  FiStar as Sparkles,
  FiZap as Zap,
} from "react-icons/fi";
import { BotbotLogo } from "@/components/botbot-logo";
import { Contribute, Roadmap } from "@/components/community";
import { HeroChat } from "@/components/hero-chat";
import { HowItWorks } from "@/components/how-it-works";
import { Reveal } from "@/components/reveal";
import { Terminal } from "@/components/terminal";
import { ThemeToggle } from "@/components/theme-toggle";

const GITHUB_URL = "https://github.com/dshzr/botbot";
const AUTHOR = {
  name: "Wellington Santiago",
  github: "https://github.com/dshzr",
  linkedin: "https://www.linkedin.com/in/wellington-santiago-dev/",
  site: "https://wellingtonsantiago.com.br",
};

export default function Home() {
  return (
    <main className="relative overflow-x-clip">
      <Nav />
      <Hero />
      <Providers />
      <section id="como-funciona" className="mx-auto max-w-6xl scroll-mt-24 px-6 py-28">
        <SectionTitle
          eyebrow="Como funciona"
          title="Do zero ao atendimento em uma tarde"
          text="Tudo pelo painel, sem código. Ou converse com o Copiloto e deixe ele montar."
        />
        <Reveal className="mt-14">
          <HowItWorks />
        </Reveal>
      </section>
      <Features />
      <OpenSource />
      <Roadmap />
      <Contribute />
      <FinalCta />
      <Footer />
    </main>
  );
}

function GithubIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

function LinkedinIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.86 0-2.14 1.45-2.14 2.94v5.67H9.34V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.07 2.07 0 1 1 0-4.14 2.07 2.07 0 0 1 0 4.14ZM7.12 20.45H3.56V9h3.56v11.45ZM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0Z" />
    </svg>
  );
}

function Logo() {
  return (
    <a href="#topo" className="flex items-center gap-2.5" aria-label="Botbot, início">
      <BotbotLogo size={32} className="size-8 drop-shadow-[0_6px_16px_rgb(10_132_255/0.45)]" />
      <span className="text-[17px] font-semibold tracking-tight">Botbot</span>
    </a>
  );
}

function Nav() {
  return (
    <header className="fixed inset-x-0 top-0 z-50">
      <div className="mx-auto mt-3 flex max-w-6xl items-center gap-6 rounded-2xl border border-white/[0.07] bg-ink/60 px-4 py-2.5 backdrop-blur-xl sm:mx-4 lg:mx-auto">
        <Logo />
        <nav className="ml-4 hidden items-center gap-6 text-sm text-white/60 md:flex">
          <a href="#como-funciona" className="transition hover:text-white">
            Como funciona
          </a>
          <a href="#funcionalidades" className="transition hover:text-white">
            Funcionalidades
          </a>
          <a href="#codigo-aberto" className="transition hover:text-white">
            Como começar
          </a>
          <a href="#em-breve" className="hidden transition hover:text-white lg:inline">
            Em breve
          </a>
          <a href="#colabore" className="hidden transition hover:text-white lg:inline">
            Colabore
          </a>
        </nav>
        <div className="ml-auto">
          <ThemeToggle />
        </div>
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-2 rounded-xl bg-white px-3.5 py-2 text-sm font-medium text-black transition hover:bg-white/85"
        >
          <GithubIcon />
          GitHub
        </a>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section id="topo" className="relative pt-36 pb-24 sm:pt-44">
      <div className="grid-bg pointer-events-none absolute inset-0 -z-10" />
      <div className="glow pointer-events-none absolute left-1/2 top-10 -z-10 h-[520px] w-[900px] -translate-x-1/2" />

      <div className="mx-auto grid max-w-6xl items-center gap-16 px-6 lg:grid-cols-[1.05fr_1fr]">
        <div>
          <Reveal>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="group inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] py-1 pl-1 pr-3 text-xs text-white/70 transition hover:border-white/20"
            >
              <span className="rounded-full bg-brand/20 px-2 py-0.5 font-medium text-brand-soft">
                Código aberto
              </span>
              Rode no seu servidor, sem mensalidade
              <ArrowRight className="size-3.5 transition group-hover:translate-x-0.5" />
            </a>
          </Reveal>
          <Reveal delay={80}>
            <h1 className="text-gradient mt-6 text-[2.6rem] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-6xl">
              Atendentes de IA que conhecem o{" "}
              <span className="text-brand-gradient">seu negócio</span>
            </h1>
          </Reveal>
          <Reveal delay={160}>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
              O Botbot responde seus clientes no WhatsApp e no site com base no que você ensina, e
              passa a conversa para a sua equipe quando precisa de uma pessoa.
            </p>
          </Reveal>
          <Reveal delay={240} className="mt-9 flex flex-wrap items-center gap-3">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="group flex items-center gap-2 rounded-xl bg-brand px-5 text-[#fff] py-3 text-sm font-semibold shadow-[0_10px_30px_-8px_rgb(10_132_255/0.8)] transition hover:brightness-110"
            >
              <GithubIcon />
              Ver no GitHub
              <ArrowRight className="size-4 transition group-hover:translate-x-0.5" />
            </a>
            <a
              href="#como-funciona"
              className="rounded-xl border border-white/10 bg-white/[0.03] px-5 py-3 text-sm font-medium text-white/80 transition hover:border-white/25 hover:text-white"
            >
              Como funciona
            </a>
          </Reveal>
          <Reveal
            delay={320}
            className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/45"
          >
            {["WhatsApp por QR code", "FAQ com busca inteligente", "Passa para humano"].map((t) => (
              <span key={t} className="flex items-center gap-2">
                <span className="size-1.5 rounded-full bg-ok" />
                {t}
              </span>
            ))}
          </Reveal>
        </div>

        <Reveal delay={200}>
          <HeroChat />
        </Reveal>
      </div>
    </section>
  );
}

function Providers() {
  const items = [
    "OpenAI",
    "Anthropic",
    "Google Gemini",
    "OpenRouter",
    "Ollama",
    "Assinatura do Claude",
    "Assinatura do ChatGPT",
    "Qualquer API compatível",
  ];
  return (
    <section className="border-y border-white/[0.06] bg-white/[0.012] py-8">
      <p className="text-center text-xs uppercase tracking-[0.2em] text-white/35">
        Use o modelo de IA que você preferir
      </p>
      <div className="relative mt-6 overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_15%,#000_85%,transparent)]">
        <div className="animate-marquee flex w-max gap-12 pr-12">
          {[...items, ...items].map((t, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: lista duplicada para o letreiro
              key={`${t}-${i}`}
              className="whitespace-nowrap text-lg font-medium text-white/40"
            >
              {t}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

function SectionTitle({ eyebrow, title, text }: { eyebrow: string; title: string; text: string }) {
  return (
    <Reveal className="mx-auto max-w-2xl text-center">
      <p className="text-sm font-medium text-brand-soft">{eyebrow}</p>
      <h2 className="text-gradient mt-3 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
        {title}
      </h2>
      <p className="mt-4 text-lg text-muted">{text}</p>
    </Reveal>
  );
}

type Feature = { icon: ReactNode; title: string; text: string; wide?: boolean };

const FEATURES: Feature[] = [
  {
    icon: <Sparkles className="size-5" />,
    title: "Copiloto",
    text: "Peça em palavras simples e ele cria atendentes, FAQs, caixas e conectores. Transforma PDF, TXT, MD ou DOCX em perguntas e respostas e lê o seu site para montar o FAQ.",
    wide: true,
  },
  {
    icon: <BookOpenText className="size-5" />,
    title: "FAQ com busca inteligente",
    text: "Perguntas, variações, documentos e páginas do site. A busca entende o sentido, não só as palavras.",
  },
  {
    icon: <Hand className="size-5" />,
    title: "Passa para a equipe",
    text: "Quando o cliente pede uma pessoa, quando o bot não sabe ou quando uma ferramenta falha. A conversa volta ao bot sozinha se ninguém responder.",
  },
  {
    icon: <MessageCircle className="size-5" />,
    title: "WhatsApp, site e página própria",
    text: "Conecte um número lendo o QR code, coloque o balão de conversa no seu site ou use um link de atendimento.",
  },
  {
    icon: <CalendarClock className="size-5" />,
    title: "Horário de atendimento",
    text: "IA o tempo todo, ou equipe no horário e IA fora dele, com mensagem de fora do expediente.",
  },
  {
    icon: <MessageSquareText className="size-5" />,
    title: "Respostas rápidas",
    text: "Textos prontos para a equipe: digite “/” na conversa e escolha o atalho.",
  },
  {
    icon: <Plug className="size-5" />,
    title: "Conectores",
    text: "Ligue o atendente aos seus sistemas por HTTP ou MCP: consultar um pedido, ver a agenda, buscar um cadastro.",
    wide: true,
  },
  {
    icon: <Image className="size-5" />,
    title: "Entende imagens",
    text: "Com um modelo que enxerga, o atendente lê as fotos que o cliente envia, como um comprovante ou um produto.",
  },
  {
    icon: <History className="size-5" />,
    title: "Versões",
    text: "Cada mudança no atendente vira uma versão. Compare e volte quando quiser.",
  },
  {
    icon: <ShieldCheck className="size-5" />,
    title: "Seguro por padrão",
    text: "Chaves e senhas criptografadas, limite de mensagens por contato e assuntos proibidos.",
  },
  {
    icon: <Inbox className="size-5" />,
    title: "Caixa de conversas da equipe",
    text: "Todas as conversas num só lugar, em tempo real: veja o que o bot respondeu, assuma quando quiser e devolva para o bot depois.",
    wide: true,
  },
  {
    icon: <DatabaseBackup className="size-5" />,
    title: "Backup diário",
    text: "Cópia automática do banco e dos arquivos, com guia de restauração.",
  },
];

function Features() {
  return (
    <section id="funcionalidades" className="mx-auto max-w-6xl scroll-mt-24 px-6 py-28">
      <SectionTitle
        eyebrow="Funcionalidades"
        title="Tudo o que o atendimento precisa"
        text="Do primeiro “oi” até a equipe assumir a conversa, sem trocar de ferramenta."
      />
      <div className="mt-16 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((f, i) => (
          <Reveal
            key={f.title}
            delay={(i % 3) * 90}
            className={f.wide ? "sm:col-span-2 lg:col-span-2" : ""}
          >
            <article
              className={`card group h-full p-6 transition duration-500 hover:-translate-y-1 hover:border-white/15 ${
                f.wide ? "ring-glow" : ""
              }`}
            >
              <span className="grid size-10 place-items-center rounded-xl bg-brand/15 text-brand-soft transition duration-500 group-hover:scale-110 group-hover:bg-brand group-hover:text-[#fff]">
                {f.icon}
              </span>
              <h3 className="mt-5 text-lg font-semibold tracking-tight">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{f.text}</p>
            </article>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

function OpenSource() {
  const points: { icon: ReactNode; title: string; text: string }[] = [
    {
      icon: <ServerCog className="size-5" />,
      title: "No seu servidor",
      text: "As conversas dos seus clientes ficam com você, não numa plataforma de terceiros.",
    },
    {
      icon: <KeyRound className="size-5" />,
      title: "Sua chave, seu custo",
      text: "Paga direto ao provedor de IA o que usar. Sem mensalidade por atendente.",
    },
    {
      icon: <FileText className="size-5" />,
      title: "Código à vista",
      text: "Leia, ajuste e contribua. Monorepo TypeScript com testes e documentação.",
    },
    {
      icon: <Zap className="size-5" />,
      title: "Stack moderna",
      text: "Next.js, Fastify, PostgreSQL com pgvector, Valkey e Docker.",
    },
  ];
  return (
    <section
      id="codigo-aberto"
      className="relative scroll-mt-24 border-y border-white/[0.06] bg-white/[0.012] py-28"
    >
      <div className="mx-auto grid max-w-6xl items-center gap-14 px-6 lg:grid-cols-2">
        <div>
          <Reveal>
            <p className="text-sm font-medium text-brand-soft">Como começar</p>
            <h2 className="text-gradient mt-3 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
              Seu, do código ao servidor
            </h2>
            <p className="mt-4 text-lg text-muted">
              Para usar, instale pelo GitHub: clone o repositório, suba com Docker e crie a sua
              conta de administrador no primeiro acesso. Sem limite de conversas.
            </p>
          </Reveal>
          <div className="mt-10 grid gap-6 sm:grid-cols-2">
            {points.map((p, i) => (
              <Reveal key={p.title} delay={i * 80}>
                <div className="flex gap-3">
                  <span className="mt-0.5 text-brand-soft">{p.icon}</span>
                  <div>
                    <h3 className="font-semibold">{p.title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{p.text}</p>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
        <Reveal delay={150}>
          <Terminal />
          <p className="mt-4 text-center text-xs text-white/35">
            Requer Node 22.19+, pnpm 11 e Docker. Detalhes no README.
          </p>
        </Reveal>
      </div>
    </section>
  );
}

function FinalCta() {
  return (
    <section className="relative mx-auto max-w-6xl px-6 py-32 text-center">
      <div className="glow pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[420px] w-[700px] -translate-x-1/2 -translate-y-1/2" />
      <Reveal>
        <BotbotLogo
          size={72}
          className="animate-float mx-auto size-18 drop-shadow-[0_16px_40px_rgb(10_132_255/0.6)]"
        />
        <h2 className="text-gradient mx-auto mt-8 max-w-3xl text-4xl font-semibold tracking-[-0.03em] sm:text-6xl">
          Comece a atender com IA hoje
        </h2>
        <p className="mx-auto mt-5 max-w-xl text-lg text-muted">
          O código está no GitHub. Deixe uma estrela, abra uma issue ou mande sua contribuição.
        </p>
        <a
          href={GITHUB_URL}
          target="_blank"
          rel="noreferrer"
          className="group mt-10 inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3.5 text-sm font-semibold text-black transition hover:bg-white/85"
        >
          <GithubIcon />
          Abrir no GitHub
          <ArrowRight className="size-4 transition group-hover:translate-x-0.5" />
        </a>
      </Reveal>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-white/[0.06]">
      <div className="mx-auto flex max-w-6xl flex-col items-center gap-6 px-6 py-10 sm:flex-row">
        <Logo />
        <p className="text-sm text-white/50 sm:ml-4">
          Feito por{" "}
          <a
            href={AUTHOR.github}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-white transition hover:text-brand-soft"
          >
            {AUTHOR.name}
          </a>{" "}
          ·{" "}
          <a
            href={AUTHOR.site}
            target="_blank"
            rel="noreferrer"
            className="transition hover:text-white"
          >
            wellingtonsantiago.com.br
          </a>
        </p>
        <div className="flex items-center gap-2 sm:ml-auto">
          <a
            href={AUTHOR.github}
            target="_blank"
            rel="noreferrer"
            aria-label="GitHub de Wellington Santiago"
            className="grid size-9 place-items-center rounded-xl border border-white/10 text-white/60 transition hover:border-white/25 hover:text-white"
          >
            <GithubIcon />
          </a>
          <a
            href={AUTHOR.linkedin}
            target="_blank"
            rel="noreferrer"
            aria-label="LinkedIn de Wellington Santiago"
            className="grid size-9 place-items-center rounded-xl border border-white/10 text-white/60 transition hover:border-white/25 hover:text-white"
          >
            <LinkedinIcon />
          </a>
        </div>
      </div>
    </footer>
  );
}
