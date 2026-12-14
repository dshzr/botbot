import { assertSafeBaseUrl } from "@botbot/agent";
import { type Db, type knowledgeSources, newId, scoped } from "@botbot/db";
import type { FileStore } from "@botbot/files";
import type { KnowledgeJob } from "@botbot/queue";

export type SourceRow = typeof knowledgeSources.$inferSelect;

/** Enfileira um job de conhecimento (injetado: a fila real é do BullMQ; nos testes, uma lista). */
export type Enqueue = (job: KnowledgeJob) => Promise<void>;
export type UrlLookup = NonNullable<Parameters<typeof assertSafeBaseUrl>[1]>["lookup"];

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export class UploadError extends Error {
  override name = "UploadError";
  readonly code: "arquivo_grande_demais" | "tipo_nao_suportado";
  constructor(code: UploadError["code"]) {
    super(code);
    this.code = code;
  }
}

export class UrlNotAllowedError extends Error {
  override name = "UrlNotAllowedError";
}

/** A fila não aceitou o job: o registro fica, mas sem indexação agendada. */
export class QueueUnavailableError extends Error {
  override name = "QueueUnavailableError";
}

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type FileKind = { mediaType: string; accepted: string[]; check: (b: Uint8Array) => boolean };

const startsWith = (bytes: Uint8Array, text: string) =>
  [...text].every((ch, i) => bytes[i] === ch.charCodeAt(0));
const looksLikeText = (bytes: Uint8Array) => !bytes.includes(0);

/** Por extensão: tipo gravado, tipos declarados aceitos e conferência do conteúdo. */
const FILE_KINDS: Record<string, FileKind> = {
  pdf: {
    mediaType: "application/pdf",
    accepted: ["application/pdf"],
    check: (b) => startsWith(b, "%PDF"),
  },
  docx: { mediaType: DOCX, accepted: [DOCX], check: (b) => startsWith(b, "PK") },
  txt: { mediaType: "text/plain", accepted: ["text/plain"], check: looksLikeText },
  md: {
    mediaType: "text/markdown",
    accepted: ["text/markdown", "text/x-markdown", "text/plain"],
    check: looksLikeText,
  },
};
FILE_KINDS.markdown = FILE_KINDS.md as FileKind;

/** Nome do arquivo sem pasta nem caracteres de controle (vira o título da fonte). */
export function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: justamente remover controles
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (cleaned || "arquivo").slice(0, 200);
}

/** Tipo aceito (extensão + tipo declarado) e conteúdo coerente; senão `null`. */
export function classifyUpload(
  filename: string,
  declaredType: string,
  bytes: Uint8Array,
): string | null {
  const ext = filename.includes(".") ? filename.split(".").pop()?.toLowerCase() : undefined;
  const kind = ext ? FILE_KINDS[ext] : undefined;
  if (!kind) return null;
  const declared = declaredType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!kind.accepted.includes(declared) && declared !== "application/octet-stream") return null;
  return kind.check(bytes) ? kind.mediaType : null;
}

const QUEUE_ERROR = "Não consegui agendar a indexação. Use “atualizar” para tentar de novo.";

export function knowledgeService(
  db: Db,
  workspaceId: string,
  deps: { files: FileStore; enqueue: Enqueue; lookup?: UrlLookup },
) {
  const sc = scoped(db, workspaceId);

  /** Enfileira depois da gravação; se a fila falhar, a fonte vira `erro` (nunca fica `na_fila` sem job). */
  async function enqueueSource(sourceId: string): Promise<void> {
    try {
      await deps.enqueue({ name: "index-source", data: { workspaceId, sourceId } });
    } catch {
      await sc.knowledgeSources.update(sourceId, { status: "erro", error: QUEUE_ERROR });
      throw new QueueUnavailableError();
    }
  }

  async function enqueueEntry(entryId: string): Promise<void> {
    try {
      await deps.enqueue({ name: "index-entry", data: { workspaceId, entryId } });
    } catch {
      throw new QueueUnavailableError();
    }
  }

  async function faqCounts(faqId: string) {
    const sources = await sc.knowledgeSources.listFor(faqId);
    return {
      entryCount: (await sc.faqEntries.listFor(faqId)).length,
      sourceCount: sources.length,
      errorCount: sources.filter((s) => s.status === "erro").length,
    };
  }

  return {
    listFaqs: async (q?: string) => {
      const rows = await sc.faqs.list(q);
      return Promise.all(rows.map(async (faq) => ({ faq, ...(await faqCounts(faq.id)) })));
    },

    faqCounts,

    /** Apaga o FAQ (o banco leva entradas, fontes e pedaços) e os arquivos das fontes. */
    removeFaq: async (faqId: string) => {
      const sources = await sc.knowledgeSources.listFor(faqId);
      const removed = await sc.faqs.remove(faqId);
      if (!removed) return null;
      for (const s of sources) if (s.fileKey) await deps.files.delete(s.fileKey).catch(() => {});
      return removed;
    },

    createEntry: async (
      faqId: string,
      input: { question: string; variations: string[]; answer: string },
    ) => {
      const entry = await sc.faqEntries.insert({ faqId, ...input });
      try {
        await enqueueEntry(entry.id);
      } catch (err) {
        // Sem job a entrada nunca seria indexada e o dono não teria como saber.
        await sc.faqEntries.remove(entry.id);
        throw err;
      }
      return entry;
    },

    updateEntry: async (
      id: string,
      patch: { question?: string; variations?: string[]; answer?: string },
    ) => {
      const before = await sc.faqEntries.get(id);
      if (!before) return null;
      const entry = await sc.faqEntries.update(id, patch);
      if (!entry) return null;
      try {
        await enqueueEntry(entry.id);
      } catch (err) {
        // Mesma regra do `createEntry`: sem job o texto novo não seria indexado e ninguém saberia.
        await sc.faqEntries.update(id, {
          question: before.question,
          variations: before.variations,
          answer: before.answer,
        });
        throw err;
      }
      return entry;
    },

    uploadFile: async (
      faqId: string,
      input: { filename: string; type: string; bytes: Uint8Array },
    ) => {
      const title = cleanFilename(input.filename);
      const mediaType = classifyUpload(title, input.type, input.bytes);
      if (!mediaType) throw new UploadError("tipo_nao_suportado");
      const fileKey = `${workspaceId}/${newId()}`;
      await deps.files.put(fileKey, input.bytes, mediaType);
      let source: SourceRow;
      try {
        source = await sc.knowledgeSources.insert({
          faqId,
          kind: "file",
          title,
          fileKey,
          mediaType,
          sizeBytes: input.bytes.byteLength,
        });
      } catch (err) {
        await deps.files.delete(fileKey).catch(() => {});
        throw err;
      }
      await enqueueSource(source.id);
      return source;
    },

    addUrl: async (faqId: string, rawUrl: string) => {
      let url: URL;
      try {
        url = new URL(rawUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocolo");
        // Estrito: bloqueia rede privada e loopback (o worker repete a checagem a cada conexão).
        await assertSafeBaseUrl(url.href, {
          allowPrivate: false,
          ...(deps.lookup ? { lookup: deps.lookup } : {}),
        });
      } catch {
        throw new UrlNotAllowedError();
      }
      const source = await sc.knowledgeSources.insert({
        faqId,
        kind: "url",
        title: url.hostname,
        url: url.href,
      });
      await enqueueSource(source.id);
      return source;
    },

    refreshSource: async (source: SourceRow) => {
      const updated = await sc.knowledgeSources.update(source.id, {
        status: "na_fila",
        error: null,
      });
      if (!updated) return null;
      await enqueueSource(source.id);
      return updated;
    },

    removeSource: async (sourceId: string) => {
      const removed = await sc.knowledgeSources.remove(sourceId);
      if (removed?.fileKey) await deps.files.delete(removed.fileKey).catch(() => {});
      return removed;
    },
  };
}
