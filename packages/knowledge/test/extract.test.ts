import { readFileSync } from "node:fs";
import { Document, ImageRun, Packer, Paragraph } from "docx";
import { describe, expect, it } from "vitest";
import { ExtractError, extractText, htmlToSections } from "../src/index.ts";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof ExtractError ? e.code : `outro: ${String(e)}`;
  }
  return undefined;
}

describe("extractText", () => {
  it("PDF de 2 páginas vira seções com o número da página", async () => {
    const sections = await extractText({
      bytes: fixture("dois-paginas.pdf"),
      mediaType: "application/pdf",
      filename: "a.pdf",
    });
    expect(sections.map((s) => s.page)).toEqual([1, 2]);
    expect(sections[0]?.text).toContain("Horario de funcionamento");
    expect(sections[1]?.text).toContain("Politica de troca");
  });

  it("PDF só com imagem lança sem_texto", async () => {
    const code = await codeOf(
      extractText({
        bytes: fixture("so-imagem.pdf"),
        mediaType: "application/pdf",
        filename: "scan.pdf",
      }),
    );
    expect(code).toBe("sem_texto");
  });

  it("PDF corrompido lança arquivo_corrompido", async () => {
    const code = await codeOf(
      extractText({
        bytes: new TextEncoder().encode("isto não é um pdf"),
        mediaType: "application/pdf",
        filename: "x.pdf",
      }),
    );
    expect(code).toBe("arquivo_corrompido");
  });

  it("DOCX usa os títulos como title", async () => {
    const sections = await extractText({
      bytes: fixture("titulos.docx"),
      mediaType: DOCX,
      filename: "t.docx",
    });
    expect(sections.map((s) => s.title)).toEqual(["Entregas", "Pagamentos"]);
    expect(sections[0]?.text).toContain("10 dias uteis");
    expect(sections[1]?.text).toContain("Pix");
    expect(sections[0]?.page).toBeNull();
  });

  it("DOCX corrompido lança arquivo_corrompido", async () => {
    const code = await codeOf(
      extractText({
        bytes: new TextEncoder().encode("não é zip"),
        mediaType: DOCX,
        filename: "x.docx",
      }),
    );
    expect(code).toBe("arquivo_corrompido");
  });

  it("Markdown usa os títulos como title", async () => {
    const sections = await extractText({
      bytes: fixture("guia.md"),
      mediaType: "text/markdown",
      filename: "g.md",
    });
    expect(sections.map((s) => s.title)).toEqual(["Guia de atendimento", "Prazos", "Contato"]);
    expect(sections[1]?.text).toBe("Respondemos em ate um dia util.");
  });

  it("Markdown ignora # dentro de bloco de código", async () => {
    const md = "# Título\n\n```sh\n# comentário\n```\n";
    const sections = await extractText({
      bytes: new TextEncoder().encode(md),
      mediaType: "text/markdown",
      filename: "c.md",
    });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.text).toContain("# comentário");
  });

  it("TXT é uma seção só; vazio lança sem_texto", async () => {
    const ok = await extractText({
      bytes: new TextEncoder().encode("linha 1\r\n\r\nlinha 2"),
      mediaType: "text/plain; charset=utf-8",
      filename: "a.txt",
    });
    expect(ok).toEqual([{ title: null, page: null, text: "linha 1\n\nlinha 2" }]);
    const code = await codeOf(
      extractText({
        bytes: new TextEncoder().encode("  \n "),
        mediaType: "text/plain",
        filename: "b.txt",
      }),
    );
    expect(code).toBe("sem_texto");
  });

  it("TXT em windows-1252 (não UTF-8) é decodificado sem U+FFFD", async () => {
    // "Atenção: preço R$ 5" em windows-1252
    const bytes = new Uint8Array([
      0x41, 0x74, 0x65, 0x6e, 0xe7, 0xe3, 0x6f, 0x3a, 0x20, 0x70, 0x72, 0x65, 0xe7, 0x6f,
    ]);
    const sections = await extractText({ bytes, mediaType: "text/plain", filename: "a.txt" });
    expect(sections[0]?.text).toBe("Atenção: preço");
    expect(sections[0]?.text).not.toContain("\uFFFD");
  });

  it("DOCX com imagem não leva a imagem (data URI) para o texto", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph("Texto antes."),
            new Paragraph({
              children: [
                new ImageRun({ type: "png", data: png, transformation: { width: 10, height: 10 } }),
              ],
            }),
            new Paragraph("Texto depois."),
          ],
        },
      ],
    });
    const bytes = new Uint8Array(await Packer.toBuffer(doc));
    const sections = await extractText({ bytes, mediaType: DOCX, filename: "i.docx" });
    const text = sections.map((s) => s.text).join("\n");
    expect(text).toContain("Texto antes.");
    expect(text).toContain("Texto depois.");
    expect(text).not.toContain("base64");
    expect(text.length).toBeLessThan(100);
  });

  it("tipo estranho ou .exe lança tipo_nao_suportado", async () => {
    const bytes = new Uint8Array([0x4d, 0x5a, 0x90, 0x00]);
    expect(
      await codeOf(
        extractText({ bytes, mediaType: "application/x-msdownload", filename: "a.exe" }),
      ),
    ).toBe("tipo_nao_suportado");
    expect(
      await codeOf(
        extractText({ bytes, mediaType: "application/octet-stream", filename: "a.exe" }),
      ),
    ).toBe("tipo_nao_suportado");
    // a extensão não vence um tipo explícito diferente
    expect(await codeOf(extractText({ bytes, mediaType: "image/png", filename: "a.pdf" }))).toBe(
      "tipo_nao_suportado",
    );
  });
});

describe("htmlToSections", () => {
  const html = new TextDecoder().decode(fixture("pagina.html"));

  it("tira menu, rodapé, cabeçalho, lateral, formulário, script e estilo", () => {
    const text = htmlToSections(html, null)
      .map((s) => s.text)
      .join("\n");
    for (const noise of [
      "MENU_RUIDO",
      "RODAPE_RUIDO",
      "CABECALHO_RUIDO",
      "LATERAL_RUIDO",
      "FORM_RUIDO",
      "SCRIPT_RUIDO",
      "color:red",
    ]) {
      expect(text).not.toContain(noise);
    }
    expect(text).toContain("produtos artesanais");
    expect(text).toContain("frete e gratis");
  });

  it("usa h1–h3 como títulos e o <title> para o que vem antes", () => {
    const sections = htmlToSections(
      "<html><head><title>Minha Loja</title></head><body><p>Introdução.</p><h1>Sobre</h1><p>Texto A.</p><h2>Frete</h2><p>Texto B.</p></body></html>",
      null,
    );
    expect(sections).toEqual([
      { title: "Minha Loja", page: null, text: "Introdução." },
      { title: "Sobre", page: null, text: "Texto A." },
      { title: "Frete", page: null, text: "Texto B." },
    ]);
  });

  it("usa baseTitle quando não há <title>", () => {
    const sections = htmlToSections("<p>Oi</p>", "https://exemplo.com/a");
    expect(sections[0]?.title).toBe("https://exemplo.com/a");
  });

  it("separa blocos e células de tabela", () => {
    const sections = htmlToSections(
      "<ul><li>um</li><li>dois</li></ul><table><tr><td>a</td><td>b</td></tr></table>",
      null,
    );
    expect(sections[0]?.text).toBe("um\n\ndois\n\na b");
  });
});
