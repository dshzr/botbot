import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { createLoginSession, ignoreNotFound } from "./subscription-login";

type Login = { loginId: string };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("createLoginSession (cancelar o login ao fechar o diálogo)", () => {
  it("fechar com o login em andamento cancela pelo loginId", async () => {
    const cancel = vi.fn(async () => {});
    const s = createLoginSession<Login>(async () => ({ loginId: "L1" }), cancel);
    await s.started;
    s.close();
    await flush();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith("L1");
  });

  it("fechar antes de o POST responder cancela assim que o loginId chega", async () => {
    const start = deferred<Login>();
    const cancel = vi.fn(async () => {});
    const s = createLoginSession<Login>(() => start.promise, cancel);
    s.close();
    await flush();
    expect(cancel).not.toHaveBeenCalled();
    start.resolve({ loginId: "L2" });
    await s.started.catch(() => {});
    await flush();
    expect(cancel).toHaveBeenCalledWith("L2");
  });

  it("depois de fechada, a sessão não entrega o login à tela", async () => {
    const start = deferred<Login>();
    const s = createLoginSession<Login>(
      () => start.promise,
      async () => {},
    );
    const seen = vi.fn();
    s.started.then(seen, () => {});
    s.close();
    start.resolve({ loginId: "L3" });
    await flush();
    expect(s.closed).toBe(true);
    expect(seen).toHaveBeenCalledWith({ loginId: "L3" });
  });

  it("não cancela um login que já concluiu (conectado, erro ou expirado)", async () => {
    const cancel = vi.fn(async () => {});
    const s = createLoginSession<Login>(async () => ({ loginId: "L4" }), cancel);
    await s.started;
    s.markDone();
    s.close();
    await flush();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("cancela uma vez só, mesmo fechando de novo", async () => {
    const cancel = vi.fn(async () => {});
    const s = createLoginSession<Login>(async () => ({ loginId: "L5" }), cancel);
    await s.started;
    s.close();
    s.close();
    await flush();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("POST que falhou: fechar não chama o cancelamento", async () => {
    const cancel = vi.fn(async () => {});
    const s = createLoginSession<Login>(async () => {
      throw new ApiError(502, "login_indisponivel");
    }, cancel);
    await s.started.catch(() => {});
    s.close();
    await flush();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("falha do cancelamento não vira erro sem tratamento", async () => {
    const onError = vi.fn();
    const s = createLoginSession<Login>(
      async () => ({ loginId: "L6" }),
      async () => {
        throw new ApiError(500, "http_500");
      },
      onError,
    );
    await s.started;
    s.close();
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe("ignoreNotFound (DELETE do login)", () => {
  it("404 (login já terminou ou não existe) é silencioso", async () => {
    await expect(
      ignoreNotFound(Promise.reject(new ApiError(404, "not_found"))),
    ).resolves.toBeUndefined();
  });

  it("204 resolve", async () => {
    await expect(ignoreNotFound(Promise.resolve(undefined))).resolves.toBeUndefined();
  });

  it("outros erros continuam sendo erro", async () => {
    await expect(ignoreNotFound(Promise.reject(new ApiError(500, "http_500")))).rejects.toThrow();
  });
});
