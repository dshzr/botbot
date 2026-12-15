import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer, WEB_URL } from "./helpers.ts";

const s = useTestServer();
const o = useOwner(s);
const req = (opts: InjectOptions) =>
  o.req(s.app(), { ...opts, headers: { origin: WEB_URL, ...opts.headers } });

let faqId = "";
let otherFaqId = "";
beforeAll(async () => {
  faqId = (await scoped(s.db(), o.workspaceId()).faqs.insert({ name: "Loja" })).id;
  const ws = await makeWorkspace(s.db(), "Outro");
  otherFaqId = (await scoped(s.db(), ws.id).faqs.insert({ name: "Alheia" })).id;
});

describe("POST /api/faqs/:id/sources/text", () => {
  it("vira um arquivo .md na fila de indexação", async () => {
    const res = await req({
      method: "POST",
      url: `/api/faqs/${faqId}/sources/text`,
      payload: { title: "Política de trocas", text: "# Trocas\nAté 7 dias." },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ kind: "file", status: "na_fila" });
    expect(JSON.stringify(res.json())).toContain(".md");
    expect(s.jobs.at(-1)).toMatchObject({ name: "index-source" });
  });

  it("FAQ de outro workspace → 404; corpo inválido → 400; grande demais → 413", async () => {
    const other = await req({
      method: "POST",
      url: `/api/faqs/${otherFaqId}/sources/text`,
      payload: { title: "x", text: "y" },
    });
    expect(other.statusCode).toBe(404);
    const bad = await req({
      method: "POST",
      url: `/api/faqs/${faqId}/sources/text`,
      payload: { title: "", text: "y", extra: 1 },
    });
    expect(bad.statusCode).toBe(400);
    const big = await req({
      method: "POST",
      url: `/api/faqs/${faqId}/sources/text`,
      payload: { title: "Grande", text: "a".repeat(1_048_577) },
    });
    expect([400, 413]).toContain(big.statusCode);
  });
});
