import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { configFromForm, formFromInbox, type Inbox, inboxFailure, validateForm } from "./inboxes";
import { parseFrame } from "./realtime";
import {
  formatPairingCode,
  formatPhone,
  isE164,
  matchWhatsappEvent,
  normalizePhone,
  qrImageUrl,
  statusBadge,
  whatsappFailure,
  whatsappStatus,
} from "./whatsapp";

function inbox(over: Partial<Inbox> = {}): Inbox {
  return {
    id: "0193b0c4-0000-7000-8000-0000000000a1",
    name: "WhatsApp da loja",
    channel: "whatsapp_qr",
    mode: "bot",
    status: "ativa",
    attendantId: null,
    publicKey: "pk",
    schedule: { days: {} },
    outOfHoursMessage: null,
    handoffMessage: "Vou chamar alguém.",
    groupingWindowMs: 4000,
    autoReturnHours: null,
    config: {
      status: "conectado",
      phone: "+5511988887777",
      displayName: "Loja",
      statusReason: null,
      maxSendsPerHour: 200,
      staleReplyMinutes: 15,
      audience: "todos",
    },
    createdAt: "2026-12-14T12:00:00.000Z",
    updatedAt: "2026-12-14T12:00:00.000Z",
    ...over,
  };
}

describe("WhatsApp: status", () => {
  it("rótulo e cor do selo de cada status", () => {
    expect(statusBadge("aguardando_leitura")).toEqual({
      label: "Aguardando leitura",
      variant: "atencao",
    });
    expect(statusBadge("conectado")).toEqual({ label: "Conectado", variant: "ok" });
    expect(statusBadge("reconectando")).toEqual({ label: "Reconectando", variant: "atencao" });
    expect(statusBadge("desconectado")).toEqual({ label: "Desconectado", variant: "secondary" });
    expect(statusBadge("banido")).toEqual({ label: "Banido", variant: "destructive" });
  });

  it("caixa sem status ainda conta como desconectada", () => {
    expect(whatsappStatus({})).toBe("desconectado");
    expect(whatsappStatus({ status: "conectado" })).toBe("conectado");
    expect(whatsappStatus({ status: "qualquer" as never })).toBe("desconectado");
  });
});

describe("WhatsApp: telefone", () => {
  it("normaliza o que a pessoa digita para E.164", () => {
    expect(normalizePhone("+55 (11) 98888-7777")).toBe("+5511988887777");
    expect(normalizePhone("55 11 98888 7777")).toBe("+5511988887777");
    expect(normalizePhone("  ")).toBe("");
  });

  it("aceita só E.164", () => {
    expect(isE164("+5511988887777")).toBe(true);
    expect(isE164("+0511988887777")).toBe(false);
    expect(isE164("+551198")).toBe(false);
    expect(isE164("5511988887777")).toBe(false);
  });

  it("mostra o número do Brasil agrupado e os outros como vieram", () => {
    expect(formatPhone("+5511988887777")).toBe("+55 11 98888-7777");
    expect(formatPhone("+551133334444")).toBe("+55 11 3333-4444");
    expect(formatPhone("+14155550100")).toBe("+14155550100");
    expect(formatPhone(null)).toBe("");
  });

  it("código de pareamento em dois blocos de 4", () => {
    expect(formatPairingCode("abcd1234")).toBe("ABCD-1234");
    expect(formatPairingCode("ABCD-1234")).toBe("ABCD-1234");
    expect(formatPairingCode("12345")).toBe("12345");
  });
});

describe("WhatsApp: QR", () => {
  it("vira uma imagem SVG em data URL", async () => {
    const url = await qrImageUrl("2@abc,def,ghi");
    expect(url.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    expect(decodeURIComponent(url)).toContain("<svg");
  });
});

describe("WhatsApp: eventos do tempo real", () => {
  const id = inbox().id;

  it("o WebSocket entrega os eventos do WhatsApp", () => {
    const frame = JSON.stringify({ type: "whatsapp.qr", payload: { inboxId: id, qr: "x" } });
    expect(parseFrame(frame)).toEqual({ type: "whatsapp.qr", payload: { inboxId: id, qr: "x" } });
    expect(
      parseFrame(JSON.stringify({ type: "whatsapp.pairing_code", payload: { inboxId: id } })),
    ).not.toBeNull();
  });

  it("filtra pela caixa e lê QR, código e caixa atualizada", () => {
    expect(
      matchWhatsappEvent({ type: "whatsapp.qr", payload: { inboxId: id, qr: "q" } }, id),
    ).toEqual({ kind: "qr", qr: "q" });
    expect(
      matchWhatsappEvent({ type: "whatsapp.qr", payload: { inboxId: "outra", qr: "q" } }, id),
    ).toBeNull();
    expect(
      matchWhatsappEvent(
        { type: "whatsapp.pairing_code", payload: { inboxId: id, code: "ABCD1234" } },
        id,
      ),
    ).toEqual({ kind: "code", code: "ABCD1234" });
    const updated = inbox({ name: "Novo" });
    expect(
      matchWhatsappEvent(
        {
          type: "inbox.updated",
          payload: { inbox: updated as unknown as Record<string, unknown> },
        },
        id,
      ),
    ).toEqual({ kind: "inbox", inbox: updated });
    expect(
      matchWhatsappEvent({ type: "inbox.updated", payload: { inbox: { id: "outra" } } }, id),
    ).toBeNull();
    expect(
      matchWhatsappEvent(
        { type: "conversation.state", payload: { conversationId: "c", state: "bot" } },
        id,
      ),
    ).toBeNull();
  });
});

describe("WhatsApp: erros da API", () => {
  it("telefone inválido vai para o campo", () => {
    expect(whatsappFailure(new ApiError(400, "telefone_invalido"))).toEqual({
      fields: { phone: "Use o número com DDI e DDD, como +55 11 98888-7777." },
      message: "Use o número com DDI e DDD, como +55 11 98888-7777.",
    });
  });

  it("caixa encerrada, canal errado e caixa de outro workspace viram aviso geral", () => {
    expect(whatsappFailure(new ApiError(409, "caixa_encerrada")).message).toBe(
      "Esta caixa foi encerrada.",
    );
    expect(whatsappFailure(new ApiError(409, "canal_errado")).message).toBe(
      "Esta caixa não é de WhatsApp.",
    );
    expect(whatsappFailure(new ApiError(404, "not_found")).message).toBe(
      "Caixa não encontrada. Recarregue a página.",
    );
  });
});

describe("WhatsApp: configurações da caixa", () => {
  it("formulário lê os padrões e devolve a config inteira do WhatsApp", () => {
    const form = formFromInbox(inbox({ config: { status: "desconectado" } }));
    expect(form.maxSendsPerHour).toBe("200");
    expect(form.staleReplyMinutes).toBe("15");
    expect(form.audience).toBe("todos");
    form.audience = "lista";
    form.allowList = ["+5511988887777"];
    form.blockList = ["+5511977776666"];
    expect(configFromForm(form, "whatsapp_qr")).toEqual({
      maxSendsPerHour: 200,
      staleReplyMinutes: 15,
      audience: "lista",
      allowList: ["+5511988887777"],
      blockList: ["+5511977776666"],
    });
  });

  it("valida limites e números das listas", () => {
    const form = formFromInbox(inbox());
    form.maxSendsPerHour = "0";
    form.staleReplyMinutes = "1441";
    form.allowList = ["11988887777"];
    form.blockList = ["+5511977776666"];
    expect(validateForm(form, "whatsapp_qr")).toEqual({
      "config.maxSendsPerHour": "Use um número inteiro de 1 a 1.000.",
      "config.staleReplyMinutes": "Use um número inteiro de 1 a 1.440.",
      "config.allowList": "Use números com DDI e DDD, como +55 11 98888-7777.",
    });
    form.maxSendsPerHour = "1000";
    form.staleReplyMinutes = "1";
    form.allowList = [];
    expect(validateForm(form, "whatsapp_qr")).toEqual({});
  });

  it("erros da API nas listas vão para o campo da lista", () => {
    const err = new ApiError(400, "invalid_body", {
      issues: [{ path: "config.blockList.2" }, { path: "config.maxSendsPerHour" }],
    });
    expect(inboxFailure(err).fields).toEqual({
      "config.blockList": "Use números com DDI e DDD, como +55 11 98888-7777.",
      "config.maxSendsPerHour": "Use um número inteiro de 1 a 1.000.",
    });
  });
});
