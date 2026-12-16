import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  applyLiveEvent,
  type CopilotEvent,
  type CopilotMessage,
  copilotErrorMessage,
  defaultProviderId,
  EMPTY_LIVE,
  formatSize,
  MAX_FILE_BYTES,
  openPending,
  pickFiles,
  safeLink,
  secretPatch,
  toPending,
  toThreadDetail,
  turnBody,
  usableProviders,
} from "./copilot";
import type { Provider } from "./providers";
import { parseFrame } from "./realtime";

const T = "11111111-1111-4111-8111-111111111111";

function provider(id: string, kind: string, status: Provider["status"] = "unknown"): Provider {
  return {
    id,
    kind: kind as Provider["kind"],
    name: id,
    baseUrl: null,
    secretPreview: null,
    status,
    lastError: null,
    createdAt: "",
    updatedAt: "",
  };
}

describe("tempo real do Copiloto", () => {
  it("parseFrame reconhece os quatro eventos do Copiloto", () => {
    for (const type of ["copilot.delta", "copilot.step", "copilot.pending", "copilot.done"]) {
      const frame = parseFrame(JSON.stringify({ type, payload: { threadId: T } }));
      expect(frame).toMatchObject({ type, payload: { threadId: T } });
    }
  });

  it("junta deltas, atualiza o passo pelo id e guarda a pendência", () => {
    const ev = (e: unknown) => e as CopilotEvent;
    let live = EMPTY_LIVE;
    live = applyLiveEvent(
      live,
      T,
      ev({ type: "copilot.delta", payload: { threadId: T, text: "Vou criar." } }),
    );
    live = applyLiveEvent(
      live,
      T,
      ev({
        type: "copilot.step",
        payload: {
          threadId: T,
          step: { id: "s1", tool: "criar_atendente", title: "Cria", status: "rodando" },
        },
      }),
    );
    live = applyLiveEvent(
      live,
      T,
      ev({
        type: "copilot.step",
        payload: {
          threadId: T,
          step: {
            id: "s1",
            tool: "criar_atendente",
            title: "Cria",
            status: "ok",
            link: "/atendentes/x",
            summary: "Criado.",
          },
        },
      }),
    );
    live = applyLiveEvent(
      live,
      T,
      ev({ type: "copilot.delta", payload: { threadId: T, text: "Pronto." } }),
    );
    live = applyLiveEvent(
      live,
      T,
      ev({
        type: "copilot.pending",
        payload: {
          threadId: T,
          pending: { id: "p1", kind: "pergunta", pergunta: "Qual o nome?", opcoes: ["A", "B"] },
        },
      }),
    );
    expect(live.text).toBe("Vou criar.\n\nPronto.");
    expect(live.steps).toEqual([
      {
        id: "s1",
        tool: "criar_atendente",
        title: "Cria",
        status: "ok",
        link: "/atendentes/x",
        summary: "Criado.",
      },
    ]);
    expect(live.pending).toEqual({
      id: "p1",
      kind: "pergunta",
      status: "aberta",
      pergunta: "Qual o nome?",
      opcoes: ["A", "B"],
    });
  });

  it("ignora eventos de outra conversa", () => {
    const live = applyLiveEvent(EMPTY_LIVE, T, {
      type: "copilot.delta",
      payload: { threadId: "outra", text: "x" },
    });
    expect(live).toBe(EMPTY_LIVE);
  });
});

describe("leitura da conversa", () => {
  it("monta mensagens com passos, anexos e pendência; descarta papel desconhecido", () => {
    const d = toThreadDetail({
      thread: {
        id: T,
        title: "Pizzaria",
        updatedAt: "2026-12-16",
        providerId: "p",
        model: "eco",
        running: true,
      },
      messages: [
        {
          id: "m1",
          role: "dono",
          text: "oi",
          attachments: [{ name: "a.pdf", mediaType: "application/pdf", size: 10, chars: 5 }],
          steps: [],
          pending: null,
        },
        { id: "m2", role: "sistema", text: "x" },
        {
          id: "m3",
          role: "copiloto",
          text: "",
          attachments: [],
          steps: [
            {
              id: "s",
              tool: "apagar_atendente",
              title: "Apagar",
              status: "erro",
              link: "https://fora.com",
              summary: "falhou",
            },
          ],
          pending: {
            id: "p",
            kind: "confirmacao",
            status: "aberta",
            tool: "apagar_atendente",
            titulo: "Apagar o atendente",
          },
        },
      ],
    });
    expect(d.thread).toMatchObject({ id: T, running: true, providerId: "p", model: "eco" });
    expect(d.messages.map((m) => m.id)).toEqual(["m1", "m3"]);
    expect(d.messages[0]?.attachments[0]?.name).toBe("a.pdf");
    expect(d.messages[1]?.steps[0]).toMatchObject({ status: "erro", link: null });
    expect(d.messages[1]?.pending).toMatchObject({
      kind: "confirmacao",
      titulo: "Apagar o atendente",
    });
  });

  it("link só interno do painel", () => {
    expect(safeLink("/atendentes/1")).toBe("/atendentes/1");
    expect(safeLink("/conversas?c=1")).toBe("/conversas?c=1");
    expect(safeLink("//evil.com")).toBeNull();
    expect(safeLink("https://evil.com")).toBeNull();
    expect(safeLink("javascript:alert(1)")).toBeNull();
  });

  it("pendência de segredo traz conector e rótulo; tipo desconhecido vira null", () => {
    expect(
      toPending({
        id: "p",
        kind: "segredo",
        connectorId: "c",
        nome: "token",
        rotulo: "Token da loja",
        conector: "Loja",
      }),
    ).toEqual({
      id: "p",
      kind: "segredo",
      status: "aberta",
      connectorId: "c",
      nome: "token",
      rotulo: "Token da loja",
      conector: "Loja",
    });
    expect(toPending({ id: "p", kind: "outra" })).toBeNull();
  });

  it("openPending: a do turno ao vivo, senão a última da conversa se ainda aberta", () => {
    const msg = (pending: CopilotMessage["pending"]): CopilotMessage => ({
      id: "m",
      role: "copiloto",
      text: "",
      createdAt: "",
      attachments: [],
      steps: [],
      pending,
    });
    const aberta = toPending({ id: "a", kind: "pergunta", pergunta: "?" });
    const fechada = toPending({ id: "f", kind: "pergunta", pergunta: "?", status: "resolvida" });
    expect(openPending([msg(aberta)], EMPTY_LIVE)?.id).toBe("a");
    expect(openPending([msg(aberta), msg(fechada)], EMPTY_LIVE)).toBeNull();
    expect(openPending([], { ...EMPTY_LIVE, pending: aberta })?.id).toBe("a");
  });
});

describe("provedor do Copiloto", () => {
  const list = [
    provider("chave", "openai"),
    provider("claude-off", "claude_subscription", "nao_conectado"),
    provider("chatgpt", "chatgpt_subscription", "ok"),
  ];

  it("assinatura conectada primeiro; assinatura sem login fica de fora", () => {
    expect(usableProviders(list).map((p) => p.id)).toEqual(["chatgpt", "chave"]);
  });

  it("padrão: o provedor da conversa, senão o primeiro utilizável, senão vazio", () => {
    const usable = usableProviders(list);
    expect(defaultProviderId(usable, "chave")).toBe("chave");
    expect(defaultProviderId(usable, "claude-off")).toBe("chatgpt");
    expect(defaultProviderId(usable, null)).toBe("chatgpt");
    expect(defaultProviderId([], null)).toBe("");
  });
});

describe("anexos", () => {
  it("aceita PDF/TXT/MD/DOCX até 10 MB e no máximo 5", () => {
    const f = (name: string, size = 10) => ({ name, size });
    const { accepted, errors } = pickFiles(
      [f("ja.pdf"), f("ja2.txt")],
      [f("a.PDF"), f("b.png"), f("c.docx", MAX_FILE_BYTES + 1), f("d.md"), f("e.txt"), f("g.txt")],
    );
    expect(accepted.map((x) => x.name)).toEqual(["a.PDF", "d.md", "e.txt"]);
    expect(errors).toEqual([
      "“b.png” não é PDF, TXT, MD ou DOCX.",
      "“c.docx” passa de 10 MB.",
      "Até 5 arquivos por mensagem.",
    ]);
  });

  it("formata o tamanho", () => {
    expect(formatSize(500)).toBe("500 B");
    expect(formatSize(2048)).toBe("2 KB");
    expect(formatSize(1.5 * 1024 * 1024)).toBe("1,5 MB");
  });

  it("turno sem anexo vai em JSON; com anexo, multipart com os campos e os arquivos", () => {
    expect(turnBody({ text: "oi", providerId: "p", model: "m", files: [] })).toEqual({
      text: "oi",
      providerId: "p",
      model: "m",
    });
    const file = new File(["conteúdo"], "menu.txt", { type: "text/plain" });
    const form = turnBody({ text: "", providerId: "p", model: "m", files: [file] }) as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("providerId")).toBe("p");
    expect(form.get("model")).toBe("m");
    expect((form.getAll("files")[0] as File).name).toBe("menu.txt");
  });
});

describe("segredo e erros", () => {
  it("segredo vai para secrets (HTTP) ou authHeader (MCP)", () => {
    expect(secretPatch("http", "token", "v")).toEqual({ secrets: { token: "v" } });
    expect(secretPatch("mcp", "authorization", "Bearer v")).toEqual({ authHeader: "Bearer v" });
  });

  it("mensagens dos códigos do Copiloto", () => {
    expect(copilotErrorMessage(new ApiError(409, "copiloto_ocupado"))).toMatch(/Parar/);
    expect(copilotErrorMessage(new ApiError(409, "copiloto_desativado"))).toMatch(/desativado/);
    expect(copilotErrorMessage(new ApiError(400, "provedor_invalido"))).toMatch(/provedor/);
    expect(copilotErrorMessage(new ApiError(415, "pdf_invalido"))).toMatch(/PDF, TXT/);
    expect(copilotErrorMessage(new ApiError(0, "network_error"))).toBe(
      "Sem conexão com o servidor.",
    );
  });

  it("saveSecret lê o tipo do conector e manda o PATCH certo", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const body = init.method === "PATCH" ? {} : { connector: { kind: "mcp" } };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal("fetch", fetcher);
    try {
      const { saveSecret } = await import("./copilot");
      await saveSecret("c1", "authorization", "Bearer x");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => `${c.init.method ?? "GET"} ${c.url}`)).toEqual([
      "GET /api/connectors/c1",
      "PATCH /api/connectors/c1",
    ]);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ authHeader: "Bearer x" });
  });
});
