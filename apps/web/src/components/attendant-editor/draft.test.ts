import { defaultAttendantConfig } from "@botbot/core/attendant-config";
import { describe, expect, it } from "vitest";
import type { AttendantDetail } from "@/lib/attendants";
import {
  draftFromDetail,
  errorsFromIssues,
  isDirty,
  isHttpUrl,
  rebaseDraft,
  sectionOfPath,
  toPayload,
  validateDraft,
} from "./draft";

function detail(): AttendantDetail {
  return {
    id: "0193b0c4-0000-7000-8000-000000000001",
    name: "Ana",
    avatarUrl: null,
    status: "active",
    lastMessageAt: null,
    createdAt: "2026-12-14T12:00:00.000Z",
    updatedAt: "2026-12-14T12:00:00.000Z",
    config: defaultAttendantConfig("Ana"),
    version: { id: "0193b0c4-0000-7000-8000-000000000002", number: 1 },
  };
}

describe("draft do editor", () => {
  it("rascunho igual ao salvo não está sujo; mudar instruções suja", () => {
    const saved = draftFromDetail(detail());
    const draft = structuredClone(saved);
    expect(isDirty(draft, saved)).toBe(false);
    draft.config.prompt.instructions = "Outra coisa";
    expect(isDirty(draft, saved)).toBe(true);
  });

  it("payload descarta entradas vazias das listas e troca textos vazios por null", () => {
    const draft = draftFromDetail(detail());
    draft.avatarUrl = "  ";
    draft.config.safety.forbiddenTopics = ["política", "  ", ""];
    draft.config.safety.handoff.keywords = [" atendente "];
    draft.config.prompt.welcomeMessage = "   ";
    draft.config.safety.farewellMessage = "";
    draft.config.model.providerId = "";
    draft.config.model.model = "";
    const payload = toPayload(draft);
    expect(payload.avatarUrl).toBeNull();
    expect(payload.config.safety.forbiddenTopics).toEqual(["política"]);
    expect(payload.config.safety.handoff.keywords).toEqual(["atendente"]);
    expect(payload.config.prompt.welcomeMessage).toBeNull();
    expect(payload.config.safety.farewellMessage).toBeNull();
    expect(payload.config.model.providerId).toBeNull();
    expect(payload.config.model.model).toBeNull();
  });

  it("o rascunho não leva inboxes.inboxIds: a caixa aponta para o atendente (R-X)", () => {
    const saved = draftFromDetail(detail());
    const draft = structuredClone(saved);
    draft.config.inboxes.inboxIds = ["0193b0c4-0000-7000-8000-0000000000a1"];
    expect("inboxes" in toPayload(draft).config).toBe(false);
    expect(isDirty(draft, saved)).toBe(false);
  });

  it("valida no cliente com mensagens em português por campo", () => {
    const draft = draftFromDetail(detail());
    draft.name = " ";
    draft.avatarUrl = "ftp://x";
    draft.config.model.maxOutputTokens = 10;
    draft.config.safety.handoff.afterUnknownAnswers = Number.NaN;
    const errors = validateDraft(draft);
    expect(errors.name).toBe("Informe o nome.");
    expect(errors.avatarUrl).toBe("Use um endereço http(s) válido.");
    expect(errors["model.maxOutputTokens"]).toBe("Entre 64 e 32.000.");
    expect(errors["safety.handoff.afterUnknownAnswers"]).toBe("Entre 1 e 10.");
    expect(validateDraft(draftFromDetail(detail()))).toEqual({});
  });

  it("reserva ligada exige provedor e modelo", () => {
    const draft = draftFromDetail(detail());
    draft.config.model.fallback = { providerId: "", model: "" };
    const errors = validateDraft(draft);
    expect(errors["model.fallback.providerId"]).toBeDefined();
    expect(errors["model.fallback.model"]).toBeDefined();
  });

  it("issues da API (caminho em pontos) viram erros por campo; índices de lista caem na lista", () => {
    expect(
      errorsFromIssues([
        { path: "model.maxOutputTokens", message: "Too small" },
        { path: "safety.forbiddenTopics.2", message: "Too small" },
        { path: "prompt.whatever", message: "Invalid" },
      ]),
    ).toEqual({
      "model.maxOutputTokens": "Entre 64 e 32.000.",
      "safety.forbiddenTopics": "Remova os itens vazios.",
      "prompt.whatever": "Valor inválido.",
    });
  });

  it("cada caminho cai na sua seção", () => {
    expect(sectionOfPath("name")).toBe("prompt");
    expect(sectionOfPath("avatarUrl")).toBe("prompt");
    expect(sectionOfPath("model.fallback.model")).toBe("modelo");
    expect(sectionOfPath("safety.handoff.keywords")).toBe("seguranca");
    expect(sectionOfPath("tools.builtin.handoff")).toBe("ferramentas");
  });

  it("isHttpUrl aceita só http(s) completo", () => {
    expect(isHttpUrl("https://exemplo.com/foto.png")).toBe(true);
    expect(isHttpUrl("http://exemplo.com")).toBe(true);
    expect(isHttpUrl("h")).toBe(false);
    expect(isHttpUrl("https:")).toBe(false);
    expect(isHttpUrl("exemplo.com/foto.png")).toBe(false);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("ftp://exemplo.com/a.png")).toBe(false);
  });

  it("salvar enquanto digita: edições feitas depois do envio sobrevivem à resposta", () => {
    const sent = draftFromDetail(detail());
    sent.config.prompt.instructions = "Enviada";
    const response = { ...detail(), version: { id: "v2", number: 2 } };
    response.config.prompt.instructions = "Enviada";
    const saved = draftFromDetail(response);

    // Nada mudou desde o envio: o rascunho vira a versão salva.
    expect(rebaseDraft(sent, structuredClone(sent), saved)).toEqual(saved);

    // Digitou depois do envio: o rascunho novo fica e continua sujo em relação à versão salva.
    const current = structuredClone(sent);
    current.config.prompt.instructions = "Enviada e mais um pouco";
    const next = rebaseDraft(sent, current, saved);
    expect(next.config.prompt.instructions).toBe("Enviada e mais um pouco");
    expect(isDirty(next, saved)).toBe(true);
  });
});
