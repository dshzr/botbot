import { existsSync, readdirSync } from "node:fs";
import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { KnowledgeJob } from "@botbot/queue";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer, WEB_URL } from "./helpers.ts";

let failQueue = false;
const queued: KnowledgeJob[] = [];
const s = useTestServer(
  {},
  {
    urlLookup: async () => [{ address: "93.184.216.34" }],
    enqueue: async (job) => {
      if (failQueue) throw new Error("fila fora do ar");
      queued.push(job);
    },
  },
);
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

const BOUNDARY = "----botbottest";
function multipartBody(filename: string, type: string, bytes: Buffer) {
  return Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}
const upload = (
  faqId: string,
  filename: string,
  type: string,
  bytes: Buffer,
  headers: Record<string, string> = {},
) =>
  req({
    method: "POST",
    url: `/api/faqs/${faqId}/sources/upload`,
    headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}`, ...headers },
    payload: multipartBody(filename, type, bytes),
  });

const PDF = Buffer.from("%PDF-1.4\nconteudo");
const filesOnDisk = () =>
  existsSync(s.filesDir) ? readdirSync(s.filesDir, { recursive: true }) : [];

let faqId = "";
beforeAll(async () => {
  faqId = (await req({ method: "POST", url: "/api/faqs", payload: { name: "Fontes" } })).json().id;
});

describe("upload de arquivo", () => {
  it("PDF → 201, arquivo no FileStore e job index-source", async () => {
    queued.length = 0;
    const res = await upload(faqId, "manual.pdf", "application/pdf", PDF);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({
      kind: "file",
      title: "manual.pdf",
      mediaType: "application/pdf",
      sizeBytes: PDF.length,
      status: "na_fila",
      chunkCount: 0,
    });
    expect(body).not.toHaveProperty("fileKey");
    const row = await scoped(s.db(), o.workspaceId()).knowledgeSources.get(body.id);
    expect(Buffer.from(await s.files.get(row?.fileKey as string))).toEqual(PDF);
    expect(queued).toEqual([
      { name: "index-source", data: { workspaceId: o.workspaceId(), sourceId: body.id } },
    ]);
    const listed = (await req({ method: "GET", url: `/api/faqs/${faqId}/sources` })).json();
    expect(listed.map((x: { id: string }) => x.id)).toContain(body.id);
  });

  it("txt e md são aceitos", async () => {
    expect((await upload(faqId, "a.txt", "text/plain", Buffer.from("olá"))).statusCode).toBe(201);
    expect((await upload(faqId, "a.md", "text/markdown", Buffer.from("# oi"))).statusCode).toBe(
      201,
    );
  });

  it("21 MB → 413 sem gravar nada nem enfileirar", async () => {
    const before = filesOnDisk().length;
    queued.length = 0;
    const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(21 * 1024 * 1024)]);
    const res = await upload(faqId, "grande.pdf", "application/pdf", big);
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: "arquivo_grande_demais" });
    expect(filesOnDisk().length).toBe(before);
    expect(queued).toEqual([]);
    const count = (await scoped(s.db(), o.workspaceId()).knowledgeSources.listFor(faqId)).length;
    expect(count).toBe(3);
  });

  it("tipo fora da lista ou conteúdo que não bate → 415", async () => {
    queued.length = 0;
    const cases: [string, string, Buffer][] = [
      ["a.zip", "application/zip", Buffer.from("PK\x03\x04")],
      ["falso.pdf", "application/pdf", Buffer.from("isto não é pdf")],
      [
        "falso.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Buffer.from("texto"),
      ],
      ["a.pdf", "application/zip", PDF],
      ["bin.txt", "text/plain", Buffer.from([0x61, 0x00, 0x62])],
      ["semextensao", "application/pdf", PDF],
    ];
    for (const [name, type, bytes] of cases) {
      const res = await upload(faqId, name, type, bytes);
      expect(res.statusCode, name).toBe(415);
      expect(res.json()).toEqual({ error: "tipo_nao_suportado" });
    }
    expect(queued).toEqual([]);
  });

  it("sem o campo file → 400", async () => {
    const res = await req({
      method: "POST",
      url: `/api/faqs/${faqId}/sources/upload`,
      headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
      payload: `--${BOUNDARY}\r\nContent-Disposition: form-data; name="x"\r\n\r\nv\r\n--${BOUNDARY}--\r\n`,
    });
    expect(res.statusCode).toBe(400);
  });

  it("Origin de outro site continua barrado (403) e nada é gravado", async () => {
    const before = filesOnDisk().length;
    const res = await upload(faqId, "x.pdf", "application/pdf", PDF, {
      origin: "http://evil.test",
    });
    expect(res.statusCode).toBe(403);
    expect(filesOnDisk().length).toBe(before);
    expect(
      (await upload(faqId, "ok.pdf", "application/pdf", PDF, { origin: WEB_URL })).statusCode,
    ).toBe(201);
  });

  it("multipart fora da rota de upload → 415", async () => {
    const res = await req({
      method: "POST",
      url: "/api/faqs",
      headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
      payload: multipartBody("a.txt", "text/plain", Buffer.from("x")),
    });
    expect(res.statusCode).toBe(415);
  });

  it("FAQ de outro workspace → 404 sem gravar", async () => {
    const other = await makeWorkspace(s.db(), "Outro");
    const foreign = (await scoped(s.db(), other.id).faqs.insert({ name: "Alheio" })).id;
    const before = filesOnDisk().length;
    const res = await upload(foreign, "a.pdf", "application/pdf", PDF);
    expect(res.statusCode).toBe(404);
    expect(filesOnDisk().length).toBe(before);
  });
});

describe("fonte por URL", () => {
  it("http(s) público → 201 e job index-source", async () => {
    queued.length = 0;
    const res = await req({
      method: "POST",
      url: `/api/faqs/${faqId}/sources/url`,
      payload: { url: "https://example.com/ajuda" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      kind: "url",
      url: "https://example.com/ajuda",
      status: "na_fila",
    });
    expect(queued).toHaveLength(1);
    expect(queued[0]?.name).toBe("index-source");
  });

  it("rede privada, loopback, metadados e outros protocolos → 400 url_nao_permitida", async () => {
    queued.length = 0;
    for (const url of [
      "http://10.0.0.1/",
      "http://127.0.0.1:8080/",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/",
      "ftp://example.com/x",
      "file:///etc/passwd",
      "isto não é url",
    ]) {
      const res = await req({
        method: "POST",
        url: `/api/faqs/${faqId}/sources/url`,
        payload: { url },
      });
      expect(res.statusCode, url).toBe(400);
      expect(res.json()).toEqual({ error: "url_nao_permitida" });
    }
    expect(queued).toEqual([]);
  });
});

describe("atualizar e apagar fonte", () => {
  it("refresh volta para na_fila, limpa o erro e enfileira", async () => {
    const created = (
      await req({
        method: "POST",
        url: `/api/faqs/${faqId}/sources/url`,
        payload: { url: "https://example.com/r" },
      })
    ).json();
    const sc = scoped(s.db(), o.workspaceId());
    await sc.knowledgeSources.update(created.id, { status: "erro", error: "falhou" });
    queued.length = 0;
    const res = await req({
      method: "POST",
      url: `/api/faqs/${faqId}/sources/${created.id}/refresh`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "na_fila", error: null });
    expect(queued).toHaveLength(1);
  });

  it("apagar fonte apaga o arquivo; apagar FAQ apaga os arquivos das fontes", async () => {
    const sc = scoped(s.db(), o.workspaceId());
    const faq2 = (
      await req({ method: "POST", url: "/api/faqs", payload: { name: "Apagar" } })
    ).json().id;
    const a = (await upload(faq2, "a.pdf", "application/pdf", PDF)).json();
    const b = (await upload(faq2, "b.pdf", "application/pdf", PDF)).json();
    const keyA = (await sc.knowledgeSources.get(a.id))?.fileKey as string;
    const keyB = (await sc.knowledgeSources.get(b.id))?.fileKey as string;
    await expect(s.files.get(keyA)).resolves.toBeDefined();

    const del = await req({ method: "DELETE", url: `/api/faqs/${faq2}/sources/${a.id}` });
    expect(del.statusCode).toBe(204);
    await expect(s.files.get(keyA)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(s.files.get(keyB)).resolves.toBeDefined();

    expect((await req({ method: "DELETE", url: `/api/faqs/${faq2}` })).statusCode).toBe(204);
    await expect(s.files.get(keyB)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fonte de outro workspace ou de outro FAQ → 404 e intocada", async () => {
    const other = await makeWorkspace(s.db(), "Outro2");
    const osc = scoped(s.db(), other.id);
    const foreignFaq = await osc.faqs.insert({ name: "A" });
    const foreignSrc = await osc.knowledgeSources.insert({
      faqId: foreignFaq.id,
      kind: "url",
      title: "t",
      url: "https://a.com",
    });
    for (const [method, suffix] of [
      ["DELETE", ""],
      ["POST", "/refresh"],
    ] as const) {
      const res = await req({
        method,
        url: `/api/faqs/${faqId}/sources/${foreignSrc.id}${suffix}`,
      });
      expect(res.statusCode).toBe(404);
      const res2 = await req({
        method,
        url: `/api/faqs/${foreignFaq.id}/sources/${foreignSrc.id}${suffix}`,
      });
      expect(res2.statusCode).toBe(404);
    }
    expect(await osc.knowledgeSources.get(foreignSrc.id)).not.toBeNull();
    expect(
      (await req({ method: "DELETE", url: `/api/faqs/${faqId}/sources/nao-uuid` })).statusCode,
    ).toBe(404);
  });

  it("fila fora do ar: a fonte vira erro (não fica na_fila sem job) e a API responde 503", async () => {
    failQueue = true;
    try {
      const up = await upload(faqId, "z.pdf", "application/pdf", PDF);
      expect(up.statusCode).toBe(503);
      expect(up.json()).toEqual({ error: "fila_indisponivel" });
      const url = await req({
        method: "POST",
        url: `/api/faqs/${faqId}/sources/url`,
        payload: { url: "https://sem-fila.example.org/x" },
      });
      expect(url.statusCode).toBe(503);
    } finally {
      failQueue = false;
    }
    const rows = await scoped(s.db(), o.workspaceId()).knowledgeSources.listFor(faqId);
    for (const title of ["z.pdf", "sem-fila.example.org"]) {
      const row = rows.find((r) => r.title === title);
      expect(row?.status).toBe("erro");
      expect(row?.error).toMatch(/agendar/);
    }
  });
});
