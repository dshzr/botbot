import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer, WEB_URL } from "./helpers.ts";

const s = useTestServer();
const o = useOwner(s);
const req = (opts: InjectOptions) =>
  o.req(s.app(), { ...opts, headers: { origin: WEB_URL, ...opts.headers } });

let otherId = "";
beforeAll(async () => {
  const ws = await makeWorkspace(s.db(), "Outro");
  otherId = (
    await scoped(s.db(), ws.id).quickReplies.insert({
      shortcut: "pix",
      title: "Pix",
      text: "Alheio",
    })
  ).id;
});

describe("respostas rápidas", () => {
  it("cria, lista, edita e apaga", async () => {
    const created = await req({
      method: "POST",
      url: "/api/quick-replies",
      payload: { shortcut: "/Pix", title: " Pagamento ", text: "Oi {{nome}}, aceitamos Pix." },
    });
    expect(created.statusCode, created.body).toBe(201);
    const qr = created.json();
    expect(qr).toMatchObject({
      shortcut: "pix",
      title: "Pagamento",
      text: "Oi {{nome}}, aceitamos Pix.",
    });

    const list = await req({ method: "GET", url: "/api/quick-replies" });
    expect(list.json().map((q: { id: string }) => q.id)).toEqual([qr.id]);

    const edited = await req({
      method: "PATCH",
      url: `/api/quick-replies/${qr.id}`,
      payload: { text: "Aceitamos Pix e cartão." },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({ shortcut: "pix", text: "Aceitamos Pix e cartão." });

    const del = await req({ method: "DELETE", url: `/api/quick-replies/${qr.id}` });
    expect(del.statusCode).toBe(204);
    expect((await req({ method: "GET", url: "/api/quick-replies" })).json()).toEqual([]);
  });

  it("atalho repetido → 409 (no POST e no PATCH)", async () => {
    const a = await req({
      method: "POST",
      url: "/api/quick-replies",
      payload: { shortcut: "ola", title: "Olá", text: "Olá!" },
    });
    expect(a.statusCode).toBe(201);
    const dup = await req({
      method: "POST",
      url: "/api/quick-replies",
      payload: { shortcut: "OLA", title: "x", text: "y" },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toEqual({ error: "atalho_em_uso" });
    const b = await req({
      method: "POST",
      url: "/api/quick-replies",
      payload: { shortcut: "tchau", title: "Tchau", text: "Tchau!" },
    });
    const clash = await req({
      method: "PATCH",
      url: `/api/quick-replies/${b.json().id}`,
      payload: { shortcut: "ola" },
    });
    expect(clash.statusCode).toBe(409);
  });

  it("valida os campos", async () => {
    const bad: object[] = [
      { shortcut: "", title: "a", text: "b" },
      { shortcut: "com espaço", title: "a", text: "b" },
      { shortcut: "ok", title: "", text: "b" },
      { shortcut: "ok", title: "a", text: "" },
      { shortcut: "ok", title: "a", text: "x".repeat(4001) },
    ];
    for (const payload of bad) {
      const res = await req({ method: "POST", url: "/api/quick-replies", payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  it("resposta de outro workspace → 404", async () => {
    expect(
      (
        await req({
          method: "PATCH",
          url: `/api/quick-replies/${otherId}`,
          payload: { title: "x" },
        })
      ).statusCode,
    ).toBe(404);
    expect((await req({ method: "DELETE", url: `/api/quick-replies/${otherId}` })).statusCode).toBe(
      404,
    );
    expect(
      (await req({ method: "GET", url: "/api/quick-replies" }))
        .json()
        .map((q: { id: string }) => q.id),
    ).not.toContain(otherId);
  });
});
