import { describe, expect, it } from "vitest";
import {
  explicitHandoffRequest,
  type InboxSchedule,
  isUnknownReply,
  isWithinSchedule,
  keywordHandoff,
  nextUnknownStreak,
  previousConversationSummary,
  renderQuickReply,
  sameMessageText,
  shouldBotReply,
  UNKNOWN_ANSWER_MESSAGE,
  unknownStreakTriggers,
} from "../src/index.ts";

const SP = "America/Sao_Paulo";
const NY = "America/New_York";
const weekdays: InboxSchedule = {
  days: {
    1: [{ start: "08:00", end: "18:00" }],
    2: [{ start: "08:00", end: "18:00" }],
    3: [{ start: "08:00", end: "18:00" }],
    4: [{ start: "08:00", end: "18:00" }],
    5: [{ start: "08:00", end: "18:00" }],
  },
};

describe("isWithinSchedule", () => {
  // 14/12/2026 é segunda; São Paulo é UTC-3 o ano todo.
  it("08:00–18:00 em São Paulo: início inclusivo, fim exclusivo (virada do horário)", () => {
    expect(isWithinSchedule(weekdays, SP, new Date("2026-12-14T07:59:59-03:00"))).toBe(false);
    expect(isWithinSchedule(weekdays, SP, new Date("2026-12-14T08:00:00-03:00"))).toBe(true);
    expect(isWithinSchedule(weekdays, SP, new Date("2026-12-14T17:59:59-03:00"))).toBe(true);
    expect(isWithinSchedule(weekdays, SP, new Date("2026-12-14T18:00:00-03:00"))).toBe(false);
  });

  it("usa o dia da semana do fuso, não o do UTC", () => {
    // Segunda 22:00 em SP já é terça 01:00 em UTC; segunda 07:00 UTC ainda é segunda 04:00 em SP.
    const late: InboxSchedule = { days: { 1: [{ start: "21:00", end: "23:00" }] } };
    expect(isWithinSchedule(late, SP, new Date("2026-12-15T01:00:00Z"))).toBe(true);
    expect(isWithinSchedule(late, "UTC", new Date("2026-12-15T01:00:00Z"))).toBe(false);
  });

  it("domingo sem faixa e sábado sem faixa ficam fora", () => {
    expect(isWithinSchedule(weekdays, SP, new Date("2026-12-13T10:00:00-03:00"))).toBe(false);
    expect(isWithinSchedule(weekdays, SP, new Date("2026-12-12T10:00:00-03:00"))).toBe(false);
    expect(isWithinSchedule({ days: {} }, SP, new Date("2026-12-14T10:00:00-03:00"))).toBe(false);
  });

  it("faixa 22:00–02:00 pertence ao dia em que começa (R-A)", () => {
    const saturdayNight: InboxSchedule = { days: { 6: [{ start: "22:00", end: "02:00" }] } };
    const at = (iso: string) => isWithinSchedule(saturdayNight, SP, new Date(iso));
    expect(at("2026-12-12T21:59:59-03:00")).toBe(false); // sábado antes
    expect(at("2026-12-12T22:00:00-03:00")).toBe(true); // sábado 22:00
    expect(at("2026-12-12T23:30:00-03:00")).toBe(true);
    expect(at("2026-12-13T00:00:00-03:00")).toBe(true); // domingo 00:00
    expect(at("2026-12-13T01:59:59-03:00")).toBe(true); // domingo 01:59:59
    expect(at("2026-12-13T02:00:00-03:00")).toBe(false); // domingo 02:00
    expect(at("2026-12-12T01:00:00-03:00")).toBe(false); // sábado 01:00 (sexta sem faixa)
    expect(at("2026-12-13T23:00:00-03:00")).toBe(false); // domingo 23:00
  });

  it("várias faixas no mesmo dia (intervalo de almoço)", () => {
    const split: InboxSchedule = {
      days: {
        1: [
          { start: "08:00", end: "12:00" },
          { start: "13:00", end: "18:00" },
        ],
      },
    };
    expect(isWithinSchedule(split, SP, new Date("2026-12-14T12:30:00-03:00"))).toBe(false);
    expect(isWithinSchedule(split, SP, new Date("2026-12-14T13:00:00-03:00"))).toBe(true);
  });

  it("horário de verão: segue a hora local de Nova York antes e depois da mudança", () => {
    // Em 2026 o horário de verão de Nova York começa no domingo 08/03 (02:00 → 03:00).
    const nine: InboxSchedule = { days: { 1: [{ start: "09:00", end: "17:00" }] } };
    // Segunda 02/03 (EST, UTC-5): 09:30 local = 14:30Z.
    expect(isWithinSchedule(nine, NY, new Date("2026-03-02T14:30:00Z"))).toBe(true);
    expect(isWithinSchedule(nine, NY, new Date("2026-03-02T13:30:00Z"))).toBe(false);
    // Segunda 09/03 (EDT, UTC-4): 09:30 local = 13:30Z; 13:30Z da semana anterior estava fora.
    expect(isWithinSchedule(nine, NY, new Date("2026-03-09T13:30:00Z"))).toBe(true);
    expect(isWithinSchedule(nine, NY, new Date("2026-03-09T12:59:59Z"))).toBe(false);
    expect(isWithinSchedule(nine, NY, new Date("2026-03-09T21:00:00Z"))).toBe(false); // 17:00 EDT
  });

  it("horário de verão: faixa que atravessa a noite da mudança", () => {
    const saturdayNight: InboxSchedule = { days: { 6: [{ start: "22:00", end: "02:30" }] } };
    // Domingo 08/03: 01:59 EST = 06:59Z (dentro); 1 min depois o relógio pula para 03:00 EDT (fora).
    expect(isWithinSchedule(saturdayNight, NY, new Date("2026-03-08T06:59:00Z"))).toBe(true);
    expect(isWithinSchedule(saturdayNight, NY, new Date("2026-03-08T07:00:00Z"))).toBe(false);
  });

  it("faixa inválida ou vazia é ignorada; 24:00 vale como fim do dia", () => {
    const odd: InboxSchedule = {
      days: {
        1: [
          { start: "8h", end: "18:00" },
          { start: "10:00", end: "10:00" },
          { start: "20:00", end: "24:00" },
        ],
      },
    };
    expect(isWithinSchedule(odd, SP, new Date("2026-12-14T09:00:00-03:00"))).toBe(false);
    expect(isWithinSchedule(odd, SP, new Date("2026-12-14T10:00:00-03:00"))).toBe(false);
    expect(isWithinSchedule(odd, SP, new Date("2026-12-14T23:59:59-03:00"))).toBe(true);
    expect(isWithinSchedule(odd, SP, new Date("2026-12-15T00:00:00-03:00"))).toBe(false);
  });
});

describe("shouldBotReply", () => {
  const base = {
    mode: "bot" as const,
    withinSchedule: false,
    conversationState: "bot" as const,
    repliesLastHour: 0,
    maxPerHour: 20,
  };

  it("ok no caso comum", () => {
    expect(shouldBotReply(base)).toEqual({ ok: true });
  });

  it("cada motivo isolado", () => {
    expect(shouldBotReply({ ...base, conversationState: "encerrada" })).toEqual({
      ok: false,
      reason: "conversa_encerrada",
    });
    expect(shouldBotReply({ ...base, conversationState: "humano" })).toEqual({
      ok: false,
      reason: "conversa_com_humano",
    });
    expect(shouldBotReply({ ...base, mode: "humano" })).toEqual({
      ok: false,
      reason: "caixa_modo_humano",
    });
    expect(shouldBotReply({ ...base, mode: "bot_fora_do_horario", withinSchedule: true })).toEqual({
      ok: false,
      reason: "dentro_do_horario_humano",
    });
    expect(shouldBotReply({ ...base, repliesLastHour: 20 })).toEqual({
      ok: false,
      reason: "limite_por_hora",
    });
  });

  it("modo bot ignora o horário; bot_fora_do_horario responde fora do horário", () => {
    expect(shouldBotReply({ ...base, withinSchedule: true })).toEqual({ ok: true });
    expect(shouldBotReply({ ...base, mode: "bot_fora_do_horario" })).toEqual({ ok: true });
    expect(shouldBotReply({ ...base, repliesLastHour: 19 })).toEqual({ ok: true });
  });

  it("ordem dos motivos (R-B)", () => {
    const all = {
      mode: "humano" as const,
      withinSchedule: true,
      conversationState: "encerrada" as const,
      repliesLastHour: 99,
      maxPerHour: 1,
    };
    expect(shouldBotReply(all)).toMatchObject({ reason: "conversa_encerrada" });
    expect(shouldBotReply({ ...all, conversationState: "humano" })).toMatchObject({
      reason: "conversa_com_humano",
    });
    expect(shouldBotReply({ ...all, conversationState: "bot" })).toMatchObject({
      reason: "caixa_modo_humano",
    });
    expect(
      shouldBotReply({ ...all, conversationState: "bot", mode: "bot_fora_do_horario" }),
    ).toMatchObject({ reason: "dentro_do_horario_humano" });
    expect(
      shouldBotReply({
        ...all,
        conversationState: "bot",
        mode: "bot_fora_do_horario",
        withinSchedule: false,
      }),
    ).toMatchObject({ reason: "limite_por_hora" });
  });
});

describe("keywordHandoff", () => {
  it("casa sem diferenciar maiúscula nem acento e devolve a palavra-chave", () => {
    expect(keywordHandoff("Quero falar com ATENDENTE", ["atendente"])).toBe("atendente");
    expect(keywordHandoff("Atendênte, por favor", ["atendente"])).toBe("atendente");
    expect(keywordHandoff("quero um atendente", ["Atendênte"])).toBe("Atendênte");
  });

  it("só palavra inteira, com fronteira Unicode (R-E)", () => {
    expect(keywordHandoff("os atendentes sumiram", ["atendente"])).toBeNull();
    expect(keywordHandoff("pré-atendente", ["atendente"])).toBe("atendente");
    expect(keywordHandoff("atendenteé", ["atendente"])).toBeNull();
    expect(keywordHandoff("atendente2", ["atendente"])).toBeNull();
    expect(keywordHandoff("humano?", ["humano"])).toBe("humano");
  });

  it("palavra-chave com várias palavras casa como frase", () => {
    expect(keywordHandoff("quero falar   com  uma Pessoa agora", ["falar com uma pessoa"])).toBe(
      "falar com uma pessoa",
    );
    expect(keywordHandoff("falar com a pessoa", ["falar com uma pessoa"])).toBeNull();
  });

  it("ignora vazias, devolve a primeira que casar e trata caracteres especiais", () => {
    expect(keywordHandoff("qualquer coisa", ["", "  "])).toBeNull();
    expect(keywordHandoff("quero humano e gerente", ["", "gerente", "humano"])).toBe("gerente");
    expect(keywordHandoff("ajuda (urgente)", ["(urgente)"])).toBe("(urgente)");
    expect(keywordHandoff("ajuda", [".*"])).toBeNull();
  });
});

describe("sequência de 'não sei'", () => {
  const turn = (replyText: string, handoff = false) => ({
    replyText,
    unknownAnswerMessage: UNKNOWN_ANSWER_MESSAGE,
    handoff,
  });

  it("com limite 2 dispara no segundo 'não sei' seguido", () => {
    const first = nextUnknownStreak(0, turn(UNKNOWN_ANSWER_MESSAGE));
    expect(first).toBe(1);
    expect(unknownStreakTriggers(first, 2)).toBe(false);
    const second = nextUnknownStreak(first, turn(UNKNOWN_ANSWER_MESSAGE));
    expect(second).toBe(2);
    expect(unknownStreakTriggers(second, 2)).toBe(true);
  });

  it("compara sem espaços nas pontas, maiúscula ou acento; outra resposta zera (R-C)", () => {
    const loose = `  ${UNKNOWN_ANSWER_MESSAGE.toUpperCase().normalize("NFD").replace(/\p{M}/gu, "")}\n`;
    expect(nextUnknownStreak(1, turn(loose))).toBe(2);
    expect(nextUnknownStreak(3, turn("O horário é das 8h às 18h."))).toBe(0);
    expect(nextUnknownStreak(1, turn("Resposta normal", true))).toBe(2);
    expect(nextUnknownStreak(0, { replyText: "", unknownAnswerMessage: "", handoff: false })).toBe(
      0,
    );
  });

  it("limite nulo ou 0 nunca dispara", () => {
    expect(unknownStreakTriggers(5, 0)).toBe(false);
    expect(unknownStreakTriggers(5, null)).toBe(false);
    expect(unknownStreakTriggers(5, undefined)).toBe(false);
    expect(unknownStreakTriggers(3, 3)).toBe(true);
  });
});

describe("isUnknownReply e sameMessageText", () => {
  it("compara como o nextUnknownStreak: sem espaço nas pontas, maiúscula ou acento", () => {
    expect(isUnknownReply("  NÃO SEI RESPONDER.  ", "Não sei responder.")).toBe(true);
    expect(isUnknownReply("nao sei responder.", "Não sei responder.")).toBe(true);
    expect(isUnknownReply("Não sei responder isso.", "Não sei responder.")).toBe(false);
    expect(isUnknownReply("", "")).toBe(false);
    expect(sameMessageText(" Até logo! ", "ATE LOGO!")).toBe(true);
    expect(sameMessageText("Até logo!", "Até mais!")).toBe(false);
  });
});

describe("previousConversationSummary", () => {
  it("sem mensagens com texto → null", () => {
    expect(previousConversationSummary([])).toBeNull();
    expect(previousConversationSummary([{ author: "contact", text: "   " }])).toBeNull();
  });

  it("10 mensagens → só as 6 últimas, em ordem, com rótulos", () => {
    const authors = ["contact", "bot"] as const;
    const msgs = Array.from({ length: 10 }, (_, i) => ({
      author: authors[i % 2] ?? "contact",
      text: `mensagem ${i + 1}`,
    }));
    const summary = previousConversationSummary(msgs);
    expect(summary).toBe(
      [
        "Contato: mensagem 5",
        "Atendente: mensagem 6",
        "Contato: mensagem 7",
        "Atendente: mensagem 8",
        "Contato: mensagem 9",
        "Atendente: mensagem 10",
      ].join("\n"),
    );
  });

  it("humano vira Atendente, sistema vira Sistema, vazias não contam e quebras viram espaço", () => {
    const summary = previousConversationSummary([
      { author: "contact", text: "oi\n\ntudo bem?" },
      { author: "human", text: "Olá!" },
      { author: "bot", text: "" },
      { author: "system", text: "Conversa encerrada" },
    ]);
    expect(summary).toBe("Contato: oi tudo bem?\nAtendente: Olá!\nSistema: Conversa encerrada");
  });

  it("respeita 800 caracteres cortando as mais antigas primeiro, com '…' (R-D)", () => {
    const msgs = Array.from({ length: 10 }, (_, i) => ({
      author: "contact" as const,
      text: `${i}`.repeat(200),
    }));
    const summary = previousConversationSummary(msgs) ?? "";
    expect(summary.length).toBeLessThanOrEqual(800);
    const lines = summary.split("\n");
    // As 3 últimas cabem inteiras (3 × 209 + 2 = 629); a 4ª de trás para frente é cortada.
    expect(lines.slice(-3)).toEqual([
      `Contato: ${"7".repeat(200)}`,
      `Contato: ${"8".repeat(200)}`,
      `Contato: ${"9".repeat(200)}`,
    ]);
    expect(lines).toHaveLength(4);
    expect(lines[0]?.startsWith(`Contato: 666`)).toBe(true);
    expect(lines[0]?.endsWith("…")).toBe(true);
    expect(summary.length).toBe(800);
  });

  it("uma mensagem enorme sozinha é cortada em 800", () => {
    const summary = previousConversationSummary([{ author: "contact", text: "a".repeat(5000) }]);
    expect(summary?.length).toBe(800);
    expect(summary?.endsWith("…")).toBe(true);
  });
});

describe("renderQuickReply", () => {
  it("{{nome}} vira o primeiro nome e {{nome_completo}} o nome completo", () => {
    expect(renderQuickReply("Olá, {{nome}}!", { name: "Maria Souza" })).toBe("Olá, Maria!");
    expect(renderQuickReply("Cliente: {{nome_completo}}", { name: "  Maria  Souza " })).toBe(
      "Cliente: Maria Souza",
    );
  });

  it("sem nome as variáveis somem, espaços duplos viram um e as quebras ficam (R-F)", () => {
    expect(renderQuickReply("Oi {{nome}} tudo bem?", { name: null })).toBe("Oi tudo bem?");
    expect(renderQuickReply("{{nome}} seu pedido saiu", { name: "  " })).toBe("seu pedido saiu");
    expect(renderQuickReply("Olá {{nome_completo}}\n\nSeu pedido saiu.", { name: null })).toBe(
      "Olá\n\nSeu pedido saiu.",
    );
  });

  it("outras variáveis ficam como estão; texto sem variável não muda", () => {
    expect(renderQuickReply("Pedido {{pedido}} de {{nome}}", { name: "Ana" })).toBe(
      "Pedido {{pedido}} de Ana",
    );
    expect(renderQuickReply("Linha  com  espaços", { name: "Ana" })).toBe("Linha  com  espaços");
  });
});

describe("explicitHandoffRequest", () => {
  it("pedidos claros por uma pessoa, sem diferenciar maiúscula nem acento", () => {
    for (const t of [
      "Quero falar com uma pessoa, por favor",
      "posso falar com um atendente?",
      "Preciso falar com ALGUÉM",
      "quero um atendente",
      "me passa pra um humano",
      "chama o vendedor",
      "Atendente",
      "humano!",
      "uma pessoa por favor",
      "quero atendimento humano",
      "tem uma pessoa de verdade aí?",
    ]) {
      expect(explicitHandoffRequest(t), t).toBe(true);
    }
  });

  it("menção sem pedido não passa a conversa", () => {
    for (const t of [
      "o atendente de ontem foi ótimo",
      "preciso de alguém pra entregar amanhã",
      "quero uma pizza grande",
      "vocês abrem domingo?",
      "os atendentes sumiram",
      "quero ser atendente aí, tem vaga?",
    ]) {
      expect(explicitHandoffRequest(t), t).toBe(false);
    }
  });
});
