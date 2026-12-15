import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  EXAMPLE_CONTACT,
  normalizeShortcut,
  previewQuickReply,
  quickReplyFailure,
  sortByShortcut,
  validateQuickReply,
} from "./quick-replies";

describe("normalizeShortcut", () => {
  it("tira espaços e a barra do começo e passa para minúsculas, como a API", () => {
    expect(normalizeShortcut("  /PIX ")).toBe("pix");
    expect(normalizeShortcut("frete_SP-1")).toBe("frete_sp-1");
    expect(normalizeShortcut("//dupla")).toBe("/dupla");
  });
});

describe("validateQuickReply", () => {
  const ok = { shortcut: "pix", title: "Pagamento", text: "Oi" };

  it("aceita o formulário válido, com barra e maiúsculas no atalho", () => {
    expect(validateQuickReply(ok)).toEqual({});
    expect(validateQuickReply({ ...ok, shortcut: "/PIX" })).toEqual({});
  });

  it("aponta cada campo inválido em pt-BR", () => {
    const errors = validateQuickReply({ shortcut: "/", title: " ", text: "" });
    expect(errors).toEqual({
      shortcut: "Informe o atalho.",
      title: "Informe o título.",
      text: "Escreva o texto.",
    });
    expect(validateQuickReply({ ...ok, shortcut: "com espaço" }).shortcut).toBe(
      "Use até 40 letras, números, _ ou -.",
    );
    expect(validateQuickReply({ ...ok, shortcut: "a".repeat(41) }).shortcut).toBeDefined();
    expect(validateQuickReply({ ...ok, title: "t".repeat(101) }).title).toBe(
      "Use até 100 caracteres.",
    );
    expect(validateQuickReply({ ...ok, text: "x".repeat(4001) }).text).toBe(
      "Use até 4.000 caracteres.",
    );
  });
});

describe("previewQuickReply", () => {
  it("usa o contato de exemplo Maria Silva nas variáveis", () => {
    expect(EXAMPLE_CONTACT.name).toBe("Maria Silva");
    expect(previewQuickReply("Oi {{nome}}, aceitamos Pix.")).toBe("Oi Maria, aceitamos Pix.");
    expect(previewQuickReply("Olá {{nome_completo}}!")).toBe("Olá Maria Silva!");
    expect(previewQuickReply("Sem variável {{outra}}")).toBe("Sem variável {{outra}}");
  });
});

describe("sortByShortcut", () => {
  it("ordena pelo atalho, como o GET", () => {
    const rows = [{ shortcut: "pix" }, { shortcut: "boleto" }, { shortcut: "frete" }];
    expect(sortByShortcut(rows).map((r) => r.shortcut)).toEqual(["boleto", "frete", "pix"]);
  });
});

describe("quickReplyFailure", () => {
  it("atalho_em_uso vira erro no campo do atalho", () => {
    const failure = quickReplyFailure(new ApiError(409, "atalho_em_uso", {}));
    expect(failure.fields).toEqual({ shortcut: "Esse atalho já está em uso" });
  });

  it("invalid_body marca os campos dos issues", () => {
    const err = new ApiError(400, "invalid_body", {
      error: "invalid_body",
      issues: [
        { path: "shortcut", message: "x" },
        { path: "text", message: "y" },
      ],
    });
    const failure = quickReplyFailure(err);
    expect(Object.keys(failure.fields).sort()).toEqual(["shortcut", "text"]);
    expect(failure.message).toBe("Confira os campos destacados.");
  });

  it("404 avisa que a resposta não existe mais; rede sem campo", () => {
    expect(quickReplyFailure(new ApiError(404, "not_found")).message).toBe(
      "Essa resposta rápida não existe mais. Recarregue a página.",
    );
    const net = quickReplyFailure(new ApiError(0, "network_error"));
    expect(net.fields).toEqual({});
    expect(net.message).toBe("Sem conexão com o servidor.");
  });
});
