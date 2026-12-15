import { ApiError, apiFetch } from "./api";
import type { SubscriptionParam } from "./providers";

/** Resposta do `POST /api/subscriptions/:kind/login`. */
export type LoginStart = {
  loginId: string;
  url: string;
  userCode: string | null;
  needsCode: boolean;
};

/** 404 do cancelamento = o login já terminou, foi substituído ou não existe: nada a fazer. */
export async function ignoreNotFound(request: Promise<unknown>): Promise<void> {
  try {
    await request;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return;
    throw err;
  }
}

/** `DELETE /api/subscriptions/:kind/login/:loginId` (404 silencioso). */
export function cancelLogin(param: SubscriptionParam, loginId: string): Promise<void> {
  return ignoreNotFound(
    apiFetch(`/api/subscriptions/${param}/login/${loginId}`, { method: "DELETE" }),
  );
}

/**
 * Um login aberto pelo diálogo. `close()` (fechar, cancelar, desmontar, recomeçar) cancela o
 * login no servidor, inclusive quando o POST só responde depois: aí o cancelamento sai assim que
 * o `loginId` chega. Login concluído (`markDone`) ou que nem começou não é cancelado.
 */
export function createLoginSession<T extends { loginId: string }>(
  start: () => Promise<T>,
  cancel: (loginId: string) => Promise<void>,
  onCancelError?: (err: unknown) => void,
) {
  let closed = false;
  let done = false;
  let loginId: string | null = null;
  let cancelled = false;

  const cancelNow = () => {
    if (cancelled || done || loginId === null) return;
    cancelled = true;
    cancel(loginId).catch((err: unknown) => onCancelError?.(err));
  };

  const started = start().then((login) => {
    loginId = login.loginId;
    if (closed) cancelNow();
    return login;
  });
  // A tela trata a falha do POST; aqui só evita rejeição sem tratamento.
  started.catch(() => {});

  return {
    started,
    get closed() {
      return closed;
    },
    /** O servidor já encerrou este login (conectado, erro, expirado, substituído). */
    markDone() {
      done = true;
    },
    close() {
      if (closed) return;
      closed = true;
      cancelNow();
    },
  };
}

export type LoginSession<T extends { loginId: string }> = ReturnType<typeof createLoginSession<T>>;
