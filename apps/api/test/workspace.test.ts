import { eq, memberships, workspaces } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

const s = useTestServer();
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);
const patch = (payload: Record<string, unknown>) =>
  req({ method: "PATCH", url: "/api/workspace", payload });

describe("PATCH /api/workspace", () => {
  let otherId = "";
  beforeAll(async () => {
    otherId = (await makeWorkspace(s.db(), "Outro")).id;
  });

  it("sem sessão → 401", async () => {
    const res = await s.app().inject({ method: "PATCH", url: "/api/workspace", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it("fuso padrão America/Sao_Paulo aparece no /api/me", async () => {
    const res = await req({ method: "GET", url: "/api/me" });
    expect(res.json().workspace.timezone).toBe("America/Sao_Paulo");
  });

  it("troca nome e fuso do próprio workspace → 200 e /api/me reflete", async () => {
    const res = await patch({ name: "  Loja Nova  ", timezone: "America/Manaus" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: o.workspaceId(),
      name: "Loja Nova",
      timezone: "America/Manaus",
    });
    const me = await req({ method: "GET", url: "/api/me" });
    expect(me.json().workspace).toMatchObject({ name: "Loja Nova", timezone: "America/Manaus" });
  });

  it("só o nome mantém o fuso", async () => {
    const res = await patch({ name: "Loja" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: "Loja", timezone: "America/Manaus" });
  });

  it("fuso fora da lista IANA → 400 com o campo", async () => {
    const res = await patch({ timezone: "Marte/Olympus" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "invalid_body" });
    expect(res.json().issues.map((i: { path: string }) => i.path)).toContain("timezone");
  });

  it("nome vazio, campo desconhecido ou corpo vazio → 400", async () => {
    expect((await patch({ name: "   " })).statusCode).toBe(400);
    expect((await patch({ id: otherId, name: "x" })).statusCode).toBe(400);
    expect((await patch({})).statusCode).toBe(400);
  });

  it("não altera outro workspace", async () => {
    await patch({ name: "Só o meu" });
    const [other] = await s.db().select().from(workspaces).where(eq(workspaces.id, otherId));
    expect(other?.name).toBe("Outro");
  });

  it("quem não é dono → 403", async () => {
    // O único papel hoje é `owner`; sem membership de dono a rota recusa.
    await s
      .db()
      .update(memberships)
      .set({ role: "member" as "owner" })
      .where(eq(memberships.userId, o.userId()));
    try {
      const res = await patch({ name: "Invasor" });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "forbidden" });
    } finally {
      await s
        .db()
        .update(memberships)
        .set({ role: "owner" })
        .where(eq(memberships.userId, o.userId()));
    }
  });
});
