import { expect, type Page, test } from "@playwright/test";
import { signIn } from "../owner.ts";

// Roda depois do projeto `setup`; worker e embedder `fake` vêm do ambiente de E2E.
test.describe.configure({ mode: "serial" });

/** PDF mínimo com uma imagem 1x1 e nenhuma camada de texto (parece um escaneado). */
function imageOnlyPdf(): Buffer {
  const stream = "q 100 0 0 100 10 10 cm /Im0 Do Q";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\u0080\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

const tab = (page: Page, name: string | RegExp) => page.getByRole("tab", { name });

test("cria FAQ, adiciona pergunta, envia fontes e busca", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "FAQ de Atendimento" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "FAQ de Atendimento" })).toBeVisible();

  // Estado vazio → diálogo de nome.
  await page.getByRole("button", { name: "Criar primeiro FAQ" }).click();
  await page.getByRole("dialog").getByLabel("Nome").fill("Loja");
  await page.getByRole("dialog").getByRole("button", { name: "Criar" }).click();
  await expect(page.getByRole("link", { name: "Loja", exact: true })).toBeVisible();

  // Segundo FAQ e busca por nome.
  await page.getByRole("button", { name: "Novo FAQ" }).click();
  await page.getByRole("dialog").getByLabel("Nome").fill("Entregas");
  await page.getByRole("dialog").getByRole("button", { name: "Criar" }).click();
  await expect(page.getByRole("link", { name: "Entregas", exact: true })).toBeVisible();
  await page.getByLabel("Buscar FAQs").fill("loj");
  await expect(page.getByRole("link", { name: "Entregas", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Loja", exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Loja", exact: true }).click();
  await expect(page).toHaveURL(/\/faq\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: "Loja" })).toBeVisible();

  // AutoLearn desabilitada.
  await expect(tab(page, /AutoLearn/)).toBeDisabled();
  await expect(tab(page, /AutoLearn/)).toContainText("Em breve");

  // Pergunta com variação.
  await page.getByRole("button", { name: "Adicionar pergunta" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Pergunta", { exact: true }).fill("Vocês aceitam Pix?");
  await dialog.getByLabel("Nova variação").fill("pode pagar com pix");
  await dialog.getByRole("button", { name: "Adicionar variação" }).click();
  await dialog.getByLabel("Resposta").fill("Sim, aceitamos Pix.");
  await dialog.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText("Vocês aceitam Pix?")).toBeVisible();
  await expect(page.getByText("pode pagar com pix")).toBeVisible();
  await expect(page.getByText("Sim, aceitamos Pix.")).toBeVisible();

  // Fontes: TXT vai de "Na fila" a "Pronto".
  await tab(page, "Fontes").click();
  await page.getByLabel("Escolher arquivo").setInputFiles({
    name: "horarios.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Abrimos de segunda a sábado, das 9h às 18h. Domingo fechado."),
  });
  const txtRow = page.getByRole("listitem").filter({ hasText: "horarios.txt" });
  await expect(txtRow.getByText("Na fila")).toBeVisible();
  await expect(txtRow.getByText("Pronto")).toBeVisible({ timeout: 30_000 });

  // PDF só com imagem → Erro com o motivo.
  await page.getByLabel("Escolher arquivo").setInputFiles({
    name: "escaneado.pdf",
    mimeType: "application/pdf",
    buffer: imageOnlyPdf(),
  });
  const pdfRow = page.getByRole("listitem").filter({ hasText: "escaneado.pdf" });
  await expect(pdfRow.getByText("Erro", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(pdfRow).toContainText("Não achei texto neste arquivo (parece uma imagem escaneada)");

  // Tipo não suportado: mensagem legível.
  await page.getByLabel("Escolher arquivo").setInputFiles({
    name: "foto.png",
    mimeType: "image/png",
    buffer: Buffer.from("x"),
  });
  await expect(
    page
      .getByRole("alert")
      .or(page.getByText(/não é suportado/i))
      .first(),
  ).toBeVisible();

  // Excluir com confirmação.
  await pdfRow.getByRole("button", { name: /Excluir/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Excluir" }).click();
  await expect(pdfRow).toHaveCount(0);
});
