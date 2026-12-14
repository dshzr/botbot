import mammoth from "mammoth";
import { extractText as extractPdfText, getDocumentProxy } from "unpdf";
import { htmlToSections } from "./html.ts";
import { ExtractError, type Section } from "./types.ts";

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type Kind = "pdf" | "docx" | "txt" | "md";

const BY_MEDIA_TYPE: Record<string, Kind> = {
  "application/pdf": "pdf",
  [DOCX_TYPE]: "docx",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/x-markdown": "md",
};

const BY_EXTENSION: Record<string, Kind> = {
  pdf: "pdf",
  docx: "docx",
  txt: "txt",
  md: "md",
  markdown: "md",
};

function detectKind(mediaType: string, filename: string): Kind | null {
  const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  const known = BY_MEDIA_TYPE[type];
  if (known) return known;
  // Só confia na extensão quando o navegador não soube dizer o tipo.
  if (type === "" || type === "application/octet-stream") {
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    return BY_EXTENSION[ext] ?? null;
  }
  return null;
}

export async function extractText(input: {
  bytes: Uint8Array;
  mediaType: string;
  filename: string;
}): Promise<Section[]> {
  const kind = detectKind(input.mediaType, input.filename);
  if (!kind) throw new ExtractError("tipo_nao_suportado");

  let sections: Section[];
  if (kind === "pdf") sections = await extractPdf(input.bytes);
  else if (kind === "docx") sections = await extractDocx(input.bytes);
  else sections = extractPlain(input.bytes, kind);

  sections = sections.filter((s) => s.text.trim() !== "");
  if (sections.length === 0) throw new ExtractError("sem_texto");
  return sections;
}

async function extractPdf(bytes: Uint8Array): Promise<Section[]> {
  let pages: string[];
  try {
    // O pdf.js assume a posse do buffer; passa uma cópia.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractPdfText(pdf, { mergePages: false });
    pages = text;
  } catch {
    throw new ExtractError("arquivo_corrompido");
  }
  return pages.map((text, i) => ({ title: null, page: i + 1, text: text.trim() }));
}

async function extractDocx(bytes: Uint8Array): Promise<Section[]> {
  try {
    const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });
    return htmlToSections(value, null);
  } catch {
    throw new ExtractError("arquivo_corrompido");
  }
}

function extractPlain(bytes: Uint8Array, kind: "txt" | "md"): Section[] {
  const raw = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  if (raw.includes("\u0000")) throw new ExtractError("arquivo_corrompido");
  const text = raw.replace(/\r\n?/g, "\n");
  return kind === "txt" ? [{ title: null, page: null, text: text.trim() }] : markdownSections(text);
}

function markdownSections(text: string): Section[] {
  const sections: Section[] = [];
  let title: string | null = null;
  let lines: string[] = [];
  let fence: string | null = null;

  const flush = () => {
    const body = lines.join("\n").trim();
    if (body) sections.push({ title, page: null, text: body });
    lines = [];
  };

  for (const line of text.split("\n")) {
    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "```";
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
    }
    const heading = fence === null ? /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line) : null;
    if (heading) {
      flush();
      title = heading[1] || title;
    } else {
      lines.push(line);
    }
  }
  flush();
  return sections;
}
