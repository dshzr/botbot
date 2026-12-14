// Gera os arquivos de test/fixtures (PDFs e DOCX). Rode: pnpm --filter @botbot/knowledge fixtures
import { writeFileSync } from "node:fs";
import { Document, HeadingLevel, Packer, Paragraph } from "docx";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

const dir = new URL("../test/fixtures/", import.meta.url);

const withText = await PDFDocument.create();
const font = await withText.embedFont(StandardFonts.Helvetica);
for (const text of [
  "Horario de funcionamento: segunda a sexta, das 9h as 18h.",
  "Politica de troca: aceitamos trocas em ate 30 dias.",
]) {
  const page = withText.addPage([400, 300]);
  page.drawText(text, { x: 20, y: 250, size: 12, font });
}
writeFileSync(new URL("dois-paginas.pdf", dir), await withText.save());

const imageOnly = await PDFDocument.create();
const p = imageOnly.addPage([400, 300]);
p.drawRectangle({ x: 20, y: 20, width: 360, height: 260, color: rgb(0.8, 0.8, 0.8) });
p.drawLine({ start: { x: 20, y: 20 }, end: { x: 380, y: 280 }, thickness: 3, color: rgb(0, 0, 0) });
writeFileSync(new URL("so-imagem.pdf", dir), await imageOnly.save());

const doc = new Document({
  sections: [
    {
      children: [
        new Paragraph({ text: "Entregas", heading: HeadingLevel.HEADING_1 }),
        new Paragraph("Entregamos em todo o Brasil em ate 10 dias uteis."),
        new Paragraph({ text: "Pagamentos", heading: HeadingLevel.HEADING_1 }),
        new Paragraph("Aceitamos Pix, boleto e cartao de credito."),
      ],
    },
  ],
});
writeFileSync(new URL("titulos.docx", dir), await Packer.toBuffer(doc));
