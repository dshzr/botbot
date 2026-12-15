import { readdirSync } from "node:fs";
import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer, WEB_URL } from "./helpers.ts";
import { usePipeline } from "./pipeline-helpers.ts";

const p = usePipeline();
const s = useTestServer({}, { ...p.serverDeps, publicChat: { limitsPrefix: p.tag } });
const o = useOwner(s);
const req = (opts: InjectOptions) =>
  o.req(s.app(), { ...opts, headers: { origin: WEB_URL, ...opts.headers } });

const BOUNDARY = "----botbot-media";
function multipartBody(filename: string, type: string, bytes: Buffer) {
  return Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}
const upload = (filename: string, type: string, bytes: Buffer) =>
  req({
    method: "POST",
    url: "/api/media",
    headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
    payload: multipartBody(filename, type, bytes),
  });

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("resto"),
]);
const PDF = Buffer.from("%PDF-1.4\nconteudo");
const OGG = Buffer.from("OggS qualquer coisa");

let otherMediaId = "";
beforeAll(async () => {
  const ws = await makeWorkspace(s.db(), "Outro");
  otherMediaId = (
    await scoped(s.db(), ws.id).media.insert({
      fileKey: `${ws.id}/alheio`,
      mediaType: "image/png",
      sizeBytes: 1,
      filename: "a.png",
    })
  ).id;
});

describe("mídia do painel", () => {
  it("envia imagem e lê de volta com nosniff e cache privado", async () => {
    const res = await upload("foto.png", "image/png", PNG);
    expect(res.statusCode, res.body).toBe(201);
    const { id } = res.json();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const got = await req({ method: "GET", url: `/api/media/${id}` });
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload.equals(PNG)).toBe(true);
    expect(got.headers["content-type"]).toBe("image/png");
    expect(got.headers["x-content-type-options"]).toBe("nosniff");
    expect(got.headers["cache-control"]).toBe("private, max-age=300");
    expect(got.headers["content-disposition"]).toBeUndefined();
  });

  it("PDF e áudio saem como anexo", async () => {
    const pdf = (await upload("nota fiscal.pdf", "application/pdf", PDF)).json().id;
    const got = await req({ method: "GET", url: `/api/media/${pdf}` });
    expect(got.headers["content-disposition"]).toMatch(/^attachment; filename="nota fiscal.pdf"/);
    const ogg = await upload("audio.ogg", "audio/ogg", OGG);
    expect(ogg.statusCode).toBe(201);
    const a = await req({ method: "GET", url: `/api/media/${ogg.json().id}` });
    expect(a.headers["content-disposition"]).toMatch(/^attachment/);
  });

  it("tipo fora da lista ou bytes que não batem com o tipo → 415", async () => {
    expect((await upload("a.txt", "text/plain", Buffer.from("oi"))).statusCode).toBe(415);
    expect((await upload("a.html", "text/html", Buffer.from("<script>"))).statusCode).toBe(415);
    expect((await upload("falsa.png", "image/png", Buffer.from("<svg onload=x>"))).statusCode).toBe(
      415,
    );
    expect((await upload("falso.pdf", "application/pdf", PNG)).statusCode).toBe(415);
    expect((await upload("falsa.jpg", "image/jpeg", PDF)).statusCode).toBe(415);
  });

  it("arquivo de 11 MB → 413 sem deixar nada gravado", async () => {
    const before = readdirSync(s.filesDir, { recursive: true }).length;
    const big = Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]);
    const res = await upload("grande.png", "image/png", big);
    expect(res.statusCode).toBe(413);
    expect(readdirSync(s.filesDir, { recursive: true }).length).toBe(before);
  });

  it("multipart só na rota de upload", async () => {
    const res = await req({
      method: "POST",
      url: "/api/quick-replies",
      headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
      payload: multipartBody("a.png", "image/png", PNG),
    });
    expect(res.statusCode).toBe(415);
  });

  it("mídia de outro workspace → 404", async () => {
    expect((await req({ method: "GET", url: `/api/media/${otherMediaId}` })).statusCode).toBe(404);
    expect((await req({ method: "GET", url: "/api/media/nao-e-uuid" })).statusCode).toBe(404);
  });
});

describe("mídia do visitante (R-AD)", () => {
  it("só a mídia enviada nas conversas do próprio visitante", async () => {
    const inbox = (
      await req({
        method: "POST",
        url: "/api/inboxes",
        payload: { name: "Widget", channel: "widget", mode: "humano" },
      })
    ).json();
    const visitor = (origin = WEB_URL) =>
      s.app().inject({
        method: "POST",
        url: `/api/public/chat/${inbox.publicKey}/session`,
        headers: { origin },
      });
    const ana = (await visitor()).json().visitorToken as string;
    const bia = (await visitor()).json().visitorToken as string;
    const say = (token: string) =>
      s.app().inject({
        method: "POST",
        url: `/api/public/chat/${inbox.publicKey}/messages`,
        headers: { origin: WEB_URL, "x-visitor-token": token },
        payload: { text: "oi" },
      });
    const conv = (await say(ana)).json().conversationId as string;
    await say(bia);

    const mediaId = (await upload("foto.png", "image/png", PNG)).json().id as string;
    const loose = (await upload("solta.png", "image/png", PNG)).json().id as string;
    const sent = await req({
      method: "POST",
      url: `/api/conversations/${conv}/messages`,
      payload: { text: "veja", mediaId },
    });
    expect(sent.statusCode, sent.body).toBe(201);

    const get = (id: string, token: string) =>
      s.app().inject({
        method: "GET",
        url: `/api/public/chat/${inbox.publicKey}/media/${id}`,
        headers: { origin: WEB_URL, "x-visitor-token": token },
      });
    // Ainda pendente: não saiu para o visitante.
    expect((await get(mediaId, ana)).statusCode).toBe(404);
    await scoped(s.db(), o.workspaceId()).messages.setSendStatus(sent.json().id, "enviada");
    const ok = await get(mediaId, ana);
    expect(ok.statusCode).toBe(200);
    expect(ok.rawPayload.equals(PNG)).toBe(true);
    expect(ok.headers["x-content-type-options"]).toBe("nosniff");
    expect(ok.headers["cache-control"]).toBe("private, max-age=300");
    expect(ok.headers["access-control-allow-origin"]).toBe(WEB_URL);
    expect((await get(mediaId, bia)).statusCode).toBe(404);
    expect((await get(loose, ana)).statusCode).toBe(404);
    expect((await get(otherMediaId, ana)).statusCode).toBe(404);
    const noToken = await s.app().inject({
      method: "GET",
      url: `/api/public/chat/${inbox.publicKey}/media/${mediaId}`,
      headers: { origin: WEB_URL },
    });
    expect(noToken.statusCode).toBe(401);
    const badOrigin = await s.app().inject({
      method: "GET",
      url: `/api/public/chat/${inbox.publicKey}/media/${mediaId}`,
      headers: { origin: "https://intruso.com", "x-visitor-token": ana },
    });
    expect(badOrigin.statusCode).toBe(403);
  });
});
