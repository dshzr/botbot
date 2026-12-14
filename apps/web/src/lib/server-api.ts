import { cookies } from "next/headers";
import type { Tema } from "./theme";

// Só no servidor (componentes de servidor): fala direto com a API, repassando o cookie do
// navegador. O navegador usa `apiFetch` (lib/api.ts) pela reescrita `/api/*`.

const API_URL = (process.env.API_URL ?? "http://localhost:3001").replace(/\/+$/, "");

export type Identity = {
  user: { id: string; name: string; email: string };
  workspace: { id: string; name: string; timezone: string };
};

export type SetupState = { needsOwner: boolean; needsToken: boolean };

async function serverGet(path: string): Promise<Response> {
  const cookie = (await cookies()).toString();
  return fetch(`${API_URL}${path}`, {
    headers: { accept: "application/json", ...(cookie ? { cookie } : {}) },
    cache: "no-store",
  });
}

export async function getSetupState(): Promise<SetupState> {
  const res = await serverGet("/api/setup");
  if (!res.ok) throw new Error(`GET /api/setup → ${res.status}`);
  return (await res.json()) as SetupState;
}

/** Identidade da sessão atual; `null` sem sessão (401). Outros erros sobem. */
export async function getIdentity(): Promise<Identity | null> {
  const res = await serverGet("/api/me");
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`GET /api/me → ${res.status}`);
  return (await res.json()) as Identity;
}

export async function getTema(): Promise<Tema> {
  const saved = (await cookies()).get("tema")?.value;
  return saved === "claro" || saved === "escuro" ? saved : "sistema";
}

/** GET autenticado que devolve JSON; sem sessão → `null`. */
export async function serverGetJson<T>(path: string): Promise<T | null> {
  const res = await serverGet(path);
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
  return (await res.json()) as T;
}
