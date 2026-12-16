import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  contactName,
  conversationError,
  countLabel,
  fileProblem,
  handoffLabel,
  listPath,
  type Message,
  prependMessages,
  prettyStepText,
  shortTime,
  toMessage,
  upsertMessage,
} from "./conversations";

const msg = (id: string, createdAt: string, text = id): Message => ({
  id,
  conversationId: "c",
  direction: "in",
  author: "contact",
  kind: "text",
  text,
  mediaId: null,
  sendStatus: null,
  sendError: null,
  agentRunId: null,
  createdAt,
});

describe("mensagens", () => {
  it("toMessage pega só os campos do contrato da linha crua do evento", () => {
    const m = toMessage({
      id: "m1",
      conversationId: "c",
      direction: "out",
      author: "bot",
      kind: "text",
      text: "oi",
      sendStatus: "enviada",
      agentRunId: "r1",
      createdAt: "2026-12-14T10:00:00.000Z",
      workspaceId: "w",
      externalId: "x",
    });
    expect(m).toEqual({
      id: "m1",
      conversationId: "c",
      direction: "out",
      author: "bot",
      kind: "text",
      text: "oi",
      mediaId: null,
      sendStatus: "enviada",
      sendError: null,
      agentRunId: "r1",
      createdAt: "2026-12-14T10:00:00.000Z",
    });
    expect(toMessage({ text: "sem id" })).toBeNull();
  });

  it("upsertMessage troca pelo id e mantém a ordem", () => {
    const list = [msg("a", "2026-01-01T00:00:01Z"), msg("c", "2026-01-01T00:00:03Z")];
    const withB = upsertMessage(list, msg("b", "2026-01-01T00:00:02Z"));
    expect(withB.map((m) => m.id)).toEqual(["a", "b", "c"]);
    const changed = upsertMessage(withB, msg("b", "2026-01-01T00:00:02Z", "novo"));
    expect(changed).toHaveLength(3);
    expect(changed[1]?.text).toBe("novo");
  });

  it("prependMessages não repete", () => {
    const list = [msg("b", "2"), msg("c", "3")];
    expect(prependMessages(list, [msg("a", "1"), msg("b", "2")]).map((m) => m.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

describe("rótulos", () => {
  it("handoff com rótulo conhecido ou texto legível", () => {
    expect(handoffLabel("palavra_chave")).toBe("Usou uma palavra-chave de passagem");
    expect(handoffLabel("pedido_do_contato")).toBe("Pediu para falar com alguém");
    expect(handoffLabel("cliente_irritado")).toBe("cliente irritado");
    expect(handoffLabel(null)).toBeNull();
  });

  it("contato sem nome é Visitante", () => {
    expect(contactName({ name: "  " })).toBe("Visitante");
    expect(contactName({ name: "Maria" })).toBe("Maria");
    expect(contactName(null)).toBe("Visitante");
  });

  it("contador do menu", () => {
    expect(countLabel(null)).toBeNull();
    expect(countLabel({ items: [], nextCursor: null })).toBeNull();
    const items = Array.from({ length: 3 }, () => ({}) as never);
    expect(countLabel({ items, nextCursor: null })).toBe("3");
    expect(countLabel({ items, nextCursor: "x" })).toBe("3+");
  });

  it("hora curta: hoje a hora, outro dia a data", () => {
    const now = new Date("2026-12-14T15:00:00Z");
    expect(shortTime("2026-12-14T14:05:00Z", "UTC", now)).toBe("14:05");
    expect(shortTime("2026-12-10T14:05:00Z", "UTC", now)).toBe("10/12");
    expect(shortTime(null, "UTC", now)).toBe("");
  });
});

describe("passos e arquivos", () => {
  it("JSON bonito quando dá, texto cru senão (máscara incluída)", () => {
    expect(prettyStepText('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyStepText("token ••••")).toBe("token ••••");
    expect(prettyStepText(null)).toBe("—");
  });

  it("confere tipo e tamanho", () => {
    expect(fileProblem({ type: "image/png", size: 10 })).toBeNull();
    expect(fileProblem({ type: "text/plain", size: 10 })).toMatch(/não é aceito/);
    expect(fileProblem({ type: "application/pdf", size: 11 * 1024 * 1024 })).toMatch(/10 MB/);
  });

  it("erros da API em português", () => {
    expect(conversationError(new ApiError(409, "conversa_encerrada"))).toMatch(/encerrada/);
    expect(conversationError(new ApiError(409, "caixa_em_modo_humano"))).toMatch(/Só a equipe/);
    expect(conversationError(new ApiError(503, "http_503"))).toMatch(/servidor/);
  });

  it("caminho da lista", () => {
    expect(listPath("humano", "")).toBe("/api/conversations?filter=humano");
    expect(listPath("todas", " maria ", "abc")).toBe(
      "/api/conversations?filter=todas&q=maria&cursor=abc",
    );
  });
});
