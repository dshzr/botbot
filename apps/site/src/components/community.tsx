import type { ReactNode } from "react";
import {
  FiAlertOctagon as Bug,
  FiActivity as Gauge,
  FiBook as Library,
  FiZap as Lightbulb,
  FiMic as Mic,
  FiHelpCircle as ShieldQuestion,
  FiTag as Tags,
  FiUser as UserRound,
  FiGitBranch as Workflow,
} from "react-icons/fi";
import { Reveal } from "@/components/reveal";

const REPO = "https://github.com/dshzr/botbot";

type Item = { icon: ReactNode; title: string; text: string; status: "fazendo" | "planejado" };

const ROADMAP: Item[] = [
  {
    icon: <Library className="size-5" />,
    title: "Biblioteca de conectores",
    text: "Catálogo pronto de serviços para ligar ao atendente com poucos cliques, com login seguro em cada um.",
    status: "fazendo",
  },
  {
    icon: <Mic className="size-5" />,
    title: "Áudio no WhatsApp",
    text: "Transcrever os áudios que o cliente manda para o atendente responder como se fosse texto.",
    status: "planejado",
  },
  {
    icon: <UserRound className="size-5" />,
    title: "Memória por cliente",
    text: "O atendente lembra de preferências e pedidos anteriores de cada contato.",
    status: "planejado",
  },
  {
    icon: <ShieldQuestion className="size-5" />,
    title: "Aprovação antes de agir",
    text: "Ações sensíveis, como cancelar um pedido, esperam o ok de alguém da equipe.",
    status: "planejado",
  },
  {
    icon: <Workflow className="size-5" />,
    title: "Rotinas e webhooks",
    text: "Mensagens agendadas e conversas iniciadas por eventos de outros sistemas.",
    status: "planejado",
  },
  {
    icon: <Gauge className="size-5" />,
    title: "Painel de métricas",
    text: "Quantas conversas o bot resolveu, quantas foram para a equipe e o que os clientes mais perguntam.",
    status: "planejado",
  },
  {
    icon: <Tags className="size-5" />,
    title: "Etiquetas e respostas sugeridas",
    text: "Organizar conversas por assunto e sugerir respostas prontas para a equipe.",
    status: "planejado",
  },
];

export function Roadmap() {
  return (
    <section id="em-breve" className="mx-auto max-w-6xl scroll-mt-24 px-6 py-28">
      <Reveal className="mx-auto max-w-2xl text-center">
        <p className="text-sm font-medium text-brand-soft">Em breve</p>
        <h2 className="text-gradient mt-3 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
          O que vem por aí
        </h2>
        <p className="mt-4 text-lg text-muted">
          O que está em construção e o que já está na fila. A ordem pode mudar com o que a
          comunidade pedir.
        </p>
      </Reveal>
      <div className="mt-16 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {ROADMAP.map((r, i) => (
          <Reveal key={r.title} delay={(i % 3) * 90} className={i === 0 ? "sm:col-span-2" : ""}>
            <article
              className={`card relative h-full p-6 transition duration-500 hover:-translate-y-1 hover:border-white/15 ${
                r.status === "fazendo" ? "ring-glow" : ""
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <span className="grid size-10 place-items-center rounded-xl bg-white/[0.06] text-white/70">
                  {r.icon}
                </span>
                {r.status === "fazendo" ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-ok/15 px-2.5 py-1 text-[11px] font-medium text-ok">
                    <span className="size-1.5 animate-pulse rounded-full bg-ok" />
                    Em construção
                  </span>
                ) : (
                  <span className="rounded-full border border-white/10 px-2.5 py-1 text-[11px] font-medium text-white/50">
                    Planejado
                  </span>
                )}
              </div>
              <h3 className="mt-5 text-lg font-semibold tracking-tight">{r.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{r.text}</p>
            </article>
          </Reveal>
        ))}
        <Reveal delay={180} className="sm:col-span-2 lg:col-span-1">
          <a
            href={`${REPO}/issues/new?template=ideia.yml`}
            target="_blank"
            rel="noreferrer"
            className="card group grid h-full min-h-48 place-items-center border-dashed p-6 text-center transition duration-500 hover:-translate-y-1 hover:border-brand/50"
          >
            <span>
              <Lightbulb className="mx-auto size-6 text-brand-soft transition group-hover:scale-110" />
              <span className="mt-3 block font-semibold">Tem uma ideia?</span>
              <span className="mt-1 block text-sm text-muted">Sugira no GitHub</span>
            </span>
          </a>
        </Reveal>
      </div>
    </section>
  );
}

const STEPS = [
  {
    title: "Procure antes",
    text: "Veja se alguém já abriu o mesmo assunto. Se sim, comente ou deixe um 👍 nele.",
  },
  {
    title: "Escolha o tipo",
    text: "Problema, para algo que não funciona. Ideia, para algo novo ou uma melhoria.",
  },
  {
    title: "Conte os detalhes",
    text: "O formulário pergunta o que você fez, o que esperava e o que aconteceu. Prints ajudam.",
  },
  {
    title: "Acompanhe",
    text: "Você recebe aviso do GitHub a cada resposta. Quer resolver você mesmo? Mande um pull request.",
  },
];

export function Contribute() {
  return (
    <section
      id="colabore"
      className="relative scroll-mt-24 border-y border-white/[0.06] bg-white/[0.012] py-28"
    >
      <div className="mx-auto grid max-w-6xl gap-14 px-6 lg:grid-cols-[1fr_1.1fr]">
        <Reveal>
          <p className="text-sm font-medium text-brand-soft">Colabore</p>
          <h2 className="text-gradient mt-3 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
            Achou um problema? Tem uma ideia?
          </h2>
          <p className="mt-4 text-lg text-muted">
            O Botbot é feito em público. Abra uma issue no GitHub: é assim que problemas são
            corrigidos e ideias entram na fila.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a
              href={`${REPO}/issues/new?template=problema.yml`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 text-sm font-semibold text-black transition hover:bg-white/85"
            >
              <Bug className="size-4" />
              Reportar um problema
            </a>
            <a
              href={`${REPO}/issues/new?template=ideia.yml`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-5 py-3 text-sm font-semibold transition hover:border-white/30"
            >
              <Lightbulb className="size-4" />
              Sugerir uma ideia
            </a>
          </div>
          <a
            href={`${REPO}/issues`}
            target="_blank"
            rel="noreferrer"
            className="mt-5 inline-block text-sm text-white/50 underline-offset-4 transition hover:text-white hover:underline"
          >
            Ver issues abertas →
          </a>
        </Reveal>

        <ol className="relative space-y-4">
          {STEPS.map((s, i) => (
            <Reveal key={s.title} delay={i * 100}>
              <li className="card flex gap-4 p-5">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand/15 text-sm font-semibold text-brand-soft">
                  {i + 1}
                </span>
                <div>
                  <h3 className="font-semibold">{s.title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted">{s.text}</p>
                </div>
              </li>
            </Reveal>
          ))}
        </ol>
      </div>
    </section>
  );
}
