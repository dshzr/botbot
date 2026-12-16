"use client";

import Image from "next/image";
import { type ReactNode, useEffect, useState } from "react";
import {
  FiBookOpen as BookOpenText,
  FiCpu as Bot,
  FiInbox as Inbox,
  FiStar as Sparkles,
} from "react-icons/fi";

type Step = { icon: ReactNode; title: string; text: string; image: string; alt: string };

const STEPS: Step[] = [
  {
    icon: <Bot className="size-5" />,
    title: "Crie o atendente",
    text: "Dê um nome, o tom de voz e as regras. Escolha o modelo de IA: OpenAI, Anthropic, Google, OpenRouter, um modelo local ou a sua assinatura do Claude ou do ChatGPT.",
    image: "/telas/atendente.webp",
    alt: "Tela de edição do atendente Lia no Botbot",
  },
  {
    icon: <BookOpenText className="size-5" />,
    title: "Ensine o seu negócio",
    text: "Cadastre perguntas e respostas, envie PDFs e documentos ou aponte o seu site. O atendente busca ali antes de responder e não inventa.",
    image: "/telas/faq.webp",
    alt: "Tela do FAQ com perguntas e respostas da padaria",
  },
  {
    icon: <Inbox className="size-5" />,
    title: "Conecte os canais",
    text: "WhatsApp pelo QR code, o balão de conversa no seu site ou uma página própria de atendimento. Cada caixa tem horário, atendente e regras.",
    image: "/telas/caixas.webp",
    alt: "Tela de caixas de entrada do Botbot",
  },
  {
    icon: <Sparkles className="size-5" />,
    title: "Ou peça ao Copiloto",
    text: "Escreva “crie um atendente para minha pizzaria” e o Copiloto monta tudo, mostrando cada passo e pedindo confirmação antes de mudanças importantes.",
    image: "/telas/copiloto.webp",
    alt: "Tela do Copiloto do Botbot",
  },
];

const STEP_MS = 6000;

export function HowItWorks() {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: "active" reinicia o tempo quando a pessoa escolhe um passo.
  useEffect(() => {
    if (paused) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setTimeout(() => setActive((a) => (a + 1) % STEPS.length), STEP_MS);
    return () => clearTimeout(t);
  }, [active, paused]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: só pausa a troca automática ao passar o mouse.
    <div
      className="grid items-center gap-10 lg:grid-cols-[minmax(0,420px)_1fr]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <ol className="flex flex-col gap-3">
        {STEPS.map((s, i) => {
          const on = i === active;
          return (
            <li key={s.title}>
              <button
                type="button"
                onClick={() => setActive(i)}
                aria-current={on}
                className={`group relative w-full overflow-hidden rounded-2xl border p-5 text-left transition-all duration-500 ${
                  on
                    ? "border-brand/40 bg-brand/[0.07]"
                    : "border-white/[0.06] bg-white/[0.015] hover:border-white/15 hover:bg-white/[0.03]"
                }`}
              >
                <div className="flex items-center gap-3">
                  <span
                    className={`grid size-9 place-items-center rounded-xl transition-colors duration-500 ${
                      on ? "bg-brand text-[#fff]" : "bg-white/[0.06] text-white/60"
                    }`}
                  >
                    {s.icon}
                  </span>
                  <span className="text-xs font-medium text-white/40">0{i + 1}</span>
                  <h3 className={`font-semibold ${on ? "text-white" : "text-white/70"}`}>
                    {s.title}
                  </h3>
                </div>
                <div
                  className={`grid transition-all duration-500 ${
                    on ? "mt-3 grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
                  }`}
                >
                  <p className="overflow-hidden text-sm leading-relaxed text-muted">{s.text}</p>
                </div>
                {on && !paused && (
                  <span
                    key={`bar-${active}`}
                    className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-gradient-to-r from-brand-soft to-brand"
                    style={{ animation: `progress ${STEP_MS}ms linear both` }}
                  />
                )}
              </button>
            </li>
          );
        })}
      </ol>

      <div className="relative">
        <div className="glow absolute -inset-10 -z-10 opacity-60" />
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-panel shadow-2xl">
          <div className="flex items-center gap-1.5 border-b border-white/10 px-4 py-3">
            <span className="size-2.5 rounded-full bg-white/15" />
            <span className="size-2.5 rounded-full bg-white/15" />
            <span className="size-2.5 rounded-full bg-white/15" />
            <span className="ml-3 rounded-md bg-white/[0.05] px-3 py-0.5 text-[11px] text-white/40">
              painel do botbot
            </span>
          </div>
          <div className="relative aspect-[1265/715]">
            {STEPS.map((s, i) => (
              <Image
                key={s.image}
                src={s.image}
                alt={s.alt}
                fill
                sizes="(min-width: 1024px) 720px, 100vw"
                priority={i === 0}
                className={`object-cover object-top transition-all duration-700 ease-out ${
                  i === active ? "scale-100 opacity-100" : "scale-[1.02] opacity-0"
                }`}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
