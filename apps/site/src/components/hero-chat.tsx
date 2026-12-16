"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  FiBook as BookOpen,
  FiCheck as Check,
  FiUserCheck as Hand,
  FiLink as Plug,
} from "react-icons/fi";

type Who = "cliente" | "bot" | "equipe" | "sistema";
type Line = { who: Who; text: string; tool?: { icon: ReactNode; label: string } };

// Roteiro ilustrativo (não é uma conversa real): mostra o fluxo do produto em loop.
const SCRIPT: Line[] = [
  { who: "cliente", text: "Oi! Vocês fazem bolo de aniversário?" },
  {
    who: "bot",
    text: "Fazemos! 🎂 Encomendas com 48h de antecedência. Sabores: chocolate, ninho com morango e prestígio.",
    tool: { icon: <BookOpen className="size-3.5" />, label: "Consultou o FAQ · Encomendas" },
  },
  { who: "cliente", text: "Quero um de chocolate pra sábado" },
  {
    who: "bot",
    text: "Anotado: chocolate, sábado. Confirmei na agenda, tem horário às 10h. Fica bom?",
    tool: { icon: <Plug className="size-3.5" />, label: "Usou o conector · Agenda" },
  },
  { who: "cliente", text: "Posso falar com uma pessoa?" },
  {
    who: "sistema",
    text: "Conversa passada para a equipe",
    tool: { icon: <Hand className="size-3.5" />, label: "Passou para humano" },
  },
  { who: "equipe", text: "Oi, aqui é a Ana! Já vi seu pedido, como posso ajudar? 😊" },
];

const BEAT_MS = 1700;

export function HeroChat() {
  const [count, setCount] = useState(0);
  const [typing, setTyping] = useState(false);
  const [tools, setTools] = useState<Line["tool"][]>([]);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setCount(SCRIPT.length);
      setTools(SCRIPT.flatMap((l) => (l.tool ? [l.tool] : [])).slice(-2));
      return;
    }
    let cancelled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const wait = (ms: number) =>
      new Promise<void>((r) => {
        timers.push(setTimeout(r, ms));
      });

    async function run() {
      while (!cancelled) {
        setCount(0);
        setTools([]);
        await wait(900);
        for (let i = 0; i < SCRIPT.length && !cancelled; i++) {
          const line = SCRIPT[i];
          if (!line) continue;
          if (line.who !== "cliente") {
            setTyping(true);
            await wait(line.who === "sistema" ? 700 : 1300);
            setTyping(false);
          }
          if (line.tool) setTools((t) => [...t, line.tool].slice(-2));
          setCount(i + 1);
          await wait(BEAT_MS);
        }
        await wait(2600);
      }
    }
    run();
    return () => {
      cancelled = true;
      for (const t of timers) clearTimeout(t);
    };
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (el && (count >= 0 || typing)) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [count, typing]);

  const shown = SCRIPT.slice(0, count);

  return (
    <div className="dark-scope relative mx-auto w-full max-w-[400px]">
      {/* Cartões flutuantes: o que o atendente fez por trás. */}
      <div className="pointer-events-none absolute -left-28 -bottom-8 z-20 hidden w-60 flex-col gap-2 lg:flex">
        {tools.map((t) =>
          t ? (
            <div
              key={t.label}
              className="animate-pop flex items-center gap-2 rounded-2xl border border-white/10 bg-[#14141a]/90 px-3 py-2.5 text-xs text-white/80 shadow-2xl backdrop-blur-xl"
            >
              <span className="grid size-6 place-items-center rounded-lg bg-brand/20 text-brand-soft">
                {t.icon}
              </span>
              {t.label}
              <Check className="ml-auto size-3.5 text-ok" />
            </div>
          ) : null,
        )}
      </div>

      <div className="ring-glow animate-float rounded-[2.4rem] bg-[#0b0b0f] p-2 shadow-[0_40px_120px_-20px_rgb(10_132_255/0.35)]">
        <div className="overflow-hidden rounded-[2rem] border border-white/10 bg-[#0f0f14]">
          <div className="flex items-center gap-3 border-b border-white/10 bg-white/[0.03] px-4 py-3">
            <span className="grid size-9 place-items-center rounded-full bg-gradient-to-br from-fuchsia-400 to-violet-600 text-sm font-semibold">
              L
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold leading-tight">Lia · Padaria Pão Quente</p>
              <p className="text-[11px] text-ok">online agora</p>
            </div>
            <span className="ml-auto rounded-full border border-white/10 px-2 py-0.5 text-[10px] uppercase tracking-wider text-white/50">
              Demonstração
            </span>
          </div>

          <div
            ref={scroller}
            className="flex h-[380px] flex-col gap-2.5 overflow-hidden px-3.5 py-4"
            aria-live="polite"
          >
            {shown.map((line) => (
              <Bubble key={line.text} line={line} />
            ))}
            {typing && (
              <div className="animate-pop flex w-fit items-center gap-1 rounded-2xl rounded-bl-md bg-white/[0.07] px-3.5 py-3">
                {[0, 150, 300].map((d) => (
                  <span
                    key={d}
                    className="typing-dot size-1.5 rounded-full bg-white/70"
                    style={{ animationDelay: `${d}ms` }}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 border-t border-white/10 px-3 py-3">
            <div className="flex-1 rounded-full bg-white/[0.06] px-4 py-2 text-xs text-white/40">
              Escreva uma mensagem…
            </div>
            <span className="grid size-8 place-items-center rounded-full bg-brand text-white">
              ↑
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Bubble({ line }: { line: Line }) {
  if (line.who === "sistema") {
    return (
      <p className="animate-pop mx-auto rounded-full border border-amber-400/20 bg-amber-400/10 px-3 py-1 text-[11px] text-amber-200">
        {line.text}
      </p>
    );
  }
  const mine = line.who === "cliente";
  return (
    <div className={`animate-pop flex flex-col ${mine ? "items-end" : "items-start"}`}>
      {line.who === "equipe" && (
        <span className="mb-1 ml-1 text-[10px] font-medium text-ok">Ana · equipe</span>
      )}
      <p
        className={`max-w-[85%] px-3.5 py-2.5 text-[13px] leading-snug ${
          mine
            ? "rounded-2xl rounded-br-md bg-brand text-white"
            : line.who === "equipe"
              ? "rounded-2xl rounded-bl-md border border-ok/25 bg-ok/10 text-white"
              : "rounded-2xl rounded-bl-md bg-white/[0.07] text-white/90"
        }`}
      >
        {line.text}
      </p>
    </div>
  );
}
