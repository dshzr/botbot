import { randomBytes } from "node:crypto";
import type { Db } from "@botbot/db";
import { getWhatsappInbox } from "@botbot/db";
import type { WAMessage } from "baileys";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { z } from "zod";
import { FakeSocket } from "./fake-socket.ts";
import type { CreateSocket } from "./socket-factory.ts";

/**
 * Harness do E2E (`WHATSAPP_FAKE_SOCKET=1`, aceito só com `NODE_ENV=test`): troca o Baileys por um
 * socket falso que nunca abre rede e simula o celular pelos pedidos do canal `whatsapp:test`.
 *
 * Como o painel vê:
 * - `connect`: o socket falso manda um QR (`whatsapp.qr` com `2@botbot-fake-qr-<n>`) e a caixa
 *   fica `aguardando_leitura`. Com sessão já lida (religar), abre direto em `conectado`.
 * - `pair`: o mesmo QR vira pedido de código; o painel recebe `whatsapp.pairing_code` `ABCD1234`.
 * - `POST /api/test/whatsapp/:id/scan {phone, name?}` (API) → `scan`: "lê o QR" com o número e a
 *   caixa fica `conectado` com `phone`/`displayName`.
 * - `POST /api/test/whatsapp/:id/inbound {from, text, name?}` (API) → `inbound`: chega uma
 *   mensagem de texto do contato pelo mesmo caminho do Baileys (`messages.upsert` `notify`).
 */
const Ref = { workspaceId: z.uuid(), inboxId: z.uuid() };
const Phone = z.string().regex(/^\+[1-9]\d{9,14}$/);
export const HarnessRequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("scan"), ...Ref, phone: Phone, name: z.string().optional() }),
  z.object({
    type: z.literal("inbound"),
    ...Ref,
    from: Phone,
    text: z.string().min(1),
    name: z.string().optional(),
  }),
]);
export type HarnessRequest = z.infer<typeof HarnessRequestSchema>;

export function createFakeHarness(deps: { db: Db; log: Logger }) {
  /** Socket atual de cada caixa (o último criado). */
  const sockets = new Map<string, FakeSocket>();
  let qrCount = 0;

  const createSocket: CreateSocket = ({ auth, inboxId }) => {
    const socket = new FakeSocket(auth);
    sockets.set(inboxId, socket);
    // Depois que o SessionManager ligou os ouvintes (mesmo tick da criação).
    setImmediate(() => {
      if (sockets.get(inboxId) !== socket || socket.ended) return;
      const me = auth.creds.me;
      if (me) {
        socket.user = me;
        socket.emit("connection.update", { connection: "open" });
      } else {
        qrCount += 1;
        socket.qr(`2@botbot-fake-qr-${qrCount}`);
      }
    });
    return socket;
  };

  /** Executa um pedido do canal de teste. `false`: caixa sem socket ou de outro workspace. */
  async function handle(request: HarnessRequest): Promise<boolean> {
    const ref = await getWhatsappInbox(deps.db, request.inboxId);
    const socket = sockets.get(request.inboxId);
    if (!ref || ref.workspaceId !== request.workspaceId || !socket || socket.ended) {
      deps.log.warn({ type: request.type, inboxId: request.inboxId }, "harness: caixa sem socket");
      return false;
    }
    if (request.type === "scan") {
      socket.open(request.phone, request.name ?? "Botbot E2E");
      return true;
    }
    const message = {
      key: {
        remoteJid: `${request.from.slice(1)}@s.whatsapp.net`,
        fromMe: false,
        id: randomBytes(10).toString("hex").toUpperCase(),
      },
      message: { conversation: request.text },
      messageTimestamp: Math.floor(Date.now() / 1000),
      ...(request.name ? { pushName: request.name } : {}),
    } as WAMessage;
    socket.emit("messages.upsert", { messages: [message], type: "notify" });
    return true;
  }

  /** Assina o canal de teste numa conexão dedicada. */
  async function subscribe(valkey: Pick<Redis, "duplicate">, channel: string) {
    const sub = valkey.duplicate();
    sub.on("error", (err) => deps.log.error({ errorType: err.name }, "harness: erro no Valkey"));
    sub.on("message", (ch: string, raw: string) => {
      if (ch !== channel) return;
      let request: HarnessRequest;
      try {
        const parsed = HarnessRequestSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) return;
        request = parsed.data;
      } catch {
        return;
      }
      handle(request).catch((err) =>
        deps.log.error(
          { errorType: err instanceof Error ? err.name : typeof err },
          "harness: falha no pedido",
        ),
      );
    });
    await sub.subscribe(channel);
    return {
      close: async () => {
        sub.removeAllListeners("message");
        await sub.quit().catch(() => sub.disconnect());
      },
    };
  }

  return { createSocket, handle, subscribe, sockets };
}
