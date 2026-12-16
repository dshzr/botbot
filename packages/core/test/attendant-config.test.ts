import { describe, expect, it } from "vitest";
import { AttendantConfigSchema, defaultAttendantConfig } from "../src/attendant-config.ts";

describe("AttendantConfigSchema", () => {
  it("o padrão é válido e tem os valores da spec 6.1", () => {
    const cfg = defaultAttendantConfig("Maria");
    expect(AttendantConfigSchema.safeParse(cfg).success).toBe(true);
    expect(cfg.prompt.tone).toBe("neutro");
    expect(cfg.prompt.language).toBe("pt-BR");
    expect(cfg.prompt.welcomeMessage).toBeNull();
    expect(cfg.prompt.unknownAnswerMessage).toBe(
      "Não tenho essa informação agora. Vou chamar uma pessoa para te ajudar.",
    );
    expect(cfg.prompt.instructions).toContain("Maria");
    expect(cfg.model.maxOutputTokens).toBe(1024);
    expect(cfg.model.providerId).toBeNull();
    expect(cfg.model.fallback).toBeNull();
    expect(cfg.safety.maxMessagesPerContactPerHour).toBe(30);
    expect(cfg.safety.handoff).toEqual({
      onExplicitRequest: true,
      keywords: [],
      afterUnknownAnswers: 1,
      onToolFailure: true,
    });
    expect(cfg.access).toEqual({ ownerOnly: true });
  });

  it("entrada parcial ({}) é preenchida com os padrões", () => {
    const r = AttendantConfigSchema.parse({});
    expect(r).toEqual(defaultAttendantConfig(""));
  });

  it("config guardada antiga (campos faltando) continua válida", () => {
    const r = AttendantConfigSchema.parse({ prompt: { instructions: "oi" }, model: {} });
    expect(r.prompt.instructions).toBe("oi");
    expect(r.model.maxOutputTokens).toBe(1024);
    expect(r.safety.handoff.afterUnknownAnswers).toBe(1);
  });

  it("maxOutputTokens fica entre 64 e 32000", () => {
    const with_ = (n: number) => ({ model: { maxOutputTokens: n } });
    expect(AttendantConfigSchema.safeParse(with_(63)).success).toBe(false);
    expect(AttendantConfigSchema.safeParse(with_(64)).success).toBe(true);
    expect(AttendantConfigSchema.safeParse(with_(32000)).success).toBe(true);
    expect(AttendantConfigSchema.safeParse(with_(32001)).success).toBe(false);
    expect(AttendantConfigSchema.safeParse(with_(100.5)).success).toBe(false);
  });

  it("afterUnknownAnswers fica entre 1 e 10", () => {
    const with_ = (n: number) => ({ safety: { handoff: { afterUnknownAnswers: n } } });
    expect(AttendantConfigSchema.safeParse(with_(0)).success).toBe(false);
    expect(AttendantConfigSchema.safeParse(with_(1)).success).toBe(true);
    expect(AttendantConfigSchema.safeParse(with_(10)).success).toBe(true);
    expect(AttendantConfigSchema.safeParse(with_(11)).success).toBe(false);
  });

  it("config sem model.providerId é válida", () => {
    const cfg = defaultAttendantConfig("A");
    cfg.model.providerId = null;
    cfg.model.model = null;
    expect(AttendantConfigSchema.safeParse(cfg).success).toBe(true);
  });

  it("campos desconhecidos são removidos em todos os níveis", () => {
    const r = AttendantConfigSchema.parse({
      extra: 1,
      prompt: { instructions: "x", lixo: true },
      safety: { handoff: { lixo: 1 } },
      model: { fallback: { providerId: "p", model: "m", lixo: 1 } },
    }) as Record<string, unknown>;
    expect(r).not.toHaveProperty("extra");
    expect(r.prompt).not.toHaveProperty("lixo");
    expect((r.safety as { handoff: object }).handoff).not.toHaveProperty("lixo");
    expect((r.model as { fallback: object }).fallback).not.toHaveProperty("lixo");
  });

  it("valida enums, idioma e access.ownerOnly", () => {
    expect(AttendantConfigSchema.safeParse({ prompt: { tone: "bravo" } }).success).toBe(false);
    expect(AttendantConfigSchema.safeParse({ prompt: { language: "" } }).success).toBe(false);
    expect(AttendantConfigSchema.safeParse({ prompt: { language: "en-US" } }).success).toBe(true);
    expect(AttendantConfigSchema.safeParse({ model: { effort: "max" } }).success).toBe(false);
    expect(AttendantConfigSchema.safeParse({ multimodal: { documents: "x" } }).success).toBe(false);
    expect(AttendantConfigSchema.safeParse({ access: { ownerOnly: false } }).success).toBe(false);
  });

  it("limites negativos ou zero em maxMessagesPerContactPerHour são rejeitados", () => {
    const with_ = (n: number) => ({ safety: { maxMessagesPerContactPerHour: n } });
    expect(AttendantConfigSchema.safeParse(with_(0)).success).toBe(false);
    expect(AttendantConfigSchema.safeParse(with_(1)).success).toBe(true);
  });
});
