import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  configFromForm,
  crossesMidnight,
  formFromInbox,
  type Inbox,
  inboxFailure,
  needsAttendantWarning,
  nextInboxIds,
  publicPageUrl,
  rangeError,
  toPatch,
  validateForm,
} from "./inboxes";

function inbox(over: Partial<Inbox> = {}): Inbox {
  return {
    id: "0193b0c4-0000-7000-8000-0000000000a1",
    name: "Site",
    channel: "widget",
    mode: "bot",
    status: "ativa",
    attendantId: "0193b0c4-0000-7000-8000-0000000000b1",
    publicKey: "pk",
    schedule: { days: {} },
    outOfHoursMessage: null,
    handoffMessage: "Vou chamar alguém.",
    groupingWindowMs: 4000,
    autoReturnHours: null,
    config: { allowedDomains: ["loja.com"], position: "right" },
    createdAt: "2026-12-14T12:00:00.000Z",
    updatedAt: "2026-12-14T12:00:00.000Z",
    ...over,
  };
}

describe("caixas de entrada", () => {
  it("avisa do modo com bot sem atendente, mas não do modo humano", () => {
    expect(needsAttendantWarning("bot", "")).toBe(true);
    expect(needsAttendantWarning("bot_fora_do_horario", null)).toBe(true);
    expect(needsAttendantWarning("bot", "x")).toBe(false);
    expect(needsAttendantWarning("humano", "")).toBe(false);
  });

  it("faixa que cruza a meia-noite vale; início igual ao fim não", () => {
    expect(crossesMidnight({ start: "22:00", end: "02:00" })).toBe(true);
    expect(crossesMidnight({ start: "09:00", end: "24:00" })).toBe(false);
    expect(rangeError({ start: "22:00", end: "02:00" })).toBeNull();
    expect(rangeError({ start: "09:00", end: "09:00" })).toBe("Início e fim iguais.");
    expect(rangeError({ start: "9:00", end: "10:00" })).toBe("Início inválido.");
  });

  it("formulário vira PATCH: segundos em ms, volta vazia = null, config inteira, dias vazios somem", () => {
    const form = formFromInbox(inbox());
    expect(form.groupingSeconds).toBe("4");
    form.groupingSeconds = "12";
    form.autoReturnHours = "";
    form.schedule = { days: { 1: [{ start: "09:00", end: "18:00" }], 2: [] } };
    form.outOfHoursMessage = "  ";
    form.allowedDomains = ["localhost"];
    const patch = toPatch(form, "widget");
    expect(patch.groupingWindowMs).toBe(12_000);
    expect(patch.autoReturnHours).toBeNull();
    expect(patch.outOfHoursMessage).toBeNull();
    expect(patch.schedule).toEqual({ days: { 1: [{ start: "09:00", end: "18:00" }] } });
    expect(patch.config).toEqual({ position: "right", allowedDomains: ["localhost"] });
    expect(patch.attendantId).toBe("0193b0c4-0000-7000-8000-0000000000b1");
  });

  it("modo humano não manda atendente; sem atendente manda null", () => {
    const form = formFromInbox(inbox());
    form.mode = "humano";
    expect("attendantId" in toPatch(form, "widget")).toBe(false);
    form.mode = "bot";
    form.attendantId = "";
    expect(toPatch(form, "widget").attendantId).toBeNull();
  });

  it("config da página pública leva só slug, título e descrição", () => {
    const form = formFromInbox(
      inbox({ channel: "pagina_publica", config: { slug: "loja", title: "Loja" } }),
    );
    form.description = "";
    expect(configFromForm(form, "pagina_publica")).toEqual({ slug: "loja", title: "Loja" });
  });

  it("valida no cliente: nome, agrupamento, volta, slug, cor e faixas", () => {
    const form = formFromInbox(inbox({ channel: "pagina_publica", config: { slug: "LO" } }));
    form.name = " ";
    form.groupingSeconds = "31";
    form.autoReturnHours = "0";
    form.schedule = { days: { 3: [{ start: "10:00", end: "10:00" }] } };
    expect(validateForm(form, "pagina_publica")).toEqual({
      name: "Informe o nome.",
      groupingWindowMs: "Use um número inteiro de 1 a 30.",
      autoReturnHours: "Use um número inteiro de 1 a 168, ou deixe vazio.",
      "schedule.days.3.0": "Início e fim iguais.",
      "config.slug": "Use de 3 a 40 letras minúsculas, números ou hífen.",
    });
    const widget = formFromInbox(inbox());
    widget.color = "azul";
    expect(validateForm(widget, "widget")).toEqual({
      "config.color": "Use uma cor no formato #rrggbb.",
    });
  });

  it("listas de números do WhatsApp: no máximo 1000, como na API", () => {
    const form = formFromInbox(inbox({ channel: "whatsapp_qr", config: {} }));
    form.allowList = Array.from({ length: 1001 }, (_, i) => `+5511${String(900000000 + i)}`);
    form.blockList = ["+5511988887777"];
    const errors = validateForm(form, "whatsapp_qr");
    expect(errors["config.allowList"]).toBe("No máximo 1000 números.");
    expect(errors["config.blockList"]).toBeUndefined();
    form.allowList = form.allowList.slice(0, 1000);
    expect(validateForm(form, "whatsapp_qr")["config.allowList"]).toBeUndefined();
  });

  it("erros da API viram mensagem em pt-BR no campo certo", () => {
    expect(inboxFailure(new ApiError(409, "slug_em_uso")).fields).toEqual({
      "config.slug": "Esse endereço já está em uso. Escolha outro.",
    });
    const invalid = inboxFailure(
      new ApiError(400, "invalid_body", {
        error: "invalid_body",
        issues: [
          { path: "config.allowedDomains.1", message: "domínio inválido" },
          { path: "schedule.days.1.0.end", message: "use HH:MM" },
          { path: "groupingWindowMs", message: "too big" },
        ],
      }),
    );
    expect(invalid.fields).toEqual({
      "config.allowedDomains": "Use só o domínio, como loja.com.br.",
      "schedule.days.1.0": "Faixa inválida.",
      groupingWindowMs: "Use um número inteiro de 1 a 30.",
    });
    expect(inboxFailure(new ApiError(400, "caixa_em_modo_humano")).message).toMatch(/modo humano/);
    expect(inboxFailure(new ApiError(400, "canal_indisponivel")).message).toBe(
      "Esse canal ainda não está disponível.",
    );
  });

  it("link da página pública e lista exata do PUT", () => {
    expect(publicPageUrl("http://localhost:3200/", "loja")).toBe("http://localhost:3200/c/loja");
    expect(nextInboxIds(["a", "b"], "c", true)).toEqual(["a", "b", "c"]);
    expect(nextInboxIds(["a", "b"], "a", false)).toEqual(["b"]);
    expect(nextInboxIds(["a"], "a", true)).toEqual(["a"]);
  });
});
