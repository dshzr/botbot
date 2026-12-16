// Operadores do drizzle reexportados: quem consome usa a mesma instância do pacote (o pnpm
// pode instalar cópias do drizzle-orm com peers diferentes, que não se misturam nos tipos).
export {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
export { createDb, type Db, type DbExecutor } from "./client.ts";
export {
  type Connector,
  type ConnectorPatch,
  type ConnectorSecretInput,
  type ConnectorTool,
  type ConnectorToolPatch,
  ConnectorCatalogConflictError,
  ConnectorValidationError,
  type NewConnector,
  type NewConnectorTool,
} from "./connectors.ts";
export type {
  AssistantMessage,
  AssistantPending,
  AssistantStep,
  AssistantThread,
} from "./copilot.ts";
export {
  type CopilotCredential,
  findActiveCopilotCredential,
  touchCopilotCredential,
} from "./copilot-credentials.ts";
export { newId } from "./ids.ts";
export { migrationsFolder, runMigrations } from "./migrate.ts";
export { getByPublicKey, getBySlug, type PublicInbox } from "./public.ts";
export * from "./schema/index.ts";
export {
  type AttendantPatch,
  CONVERSATION_FILTERS,
  type ContactData,
  type ContactPatch,
  type ConversationCursor,
  type ConversationFilter,
  type ConversationFilters,
  type ConversationPatch,
  DEFAULT_MIN_SIMILARITY,
  DuplicateShortcutError,
  type FaqEntryPatch,
  type FaqPatch,
  type HybridSearchInput,
  type InboxFilters,
  type InboxPatch,
  isUniqueViolation,
  type KnowledgeSourcePatch,
  type LastMessage,
  type ListMessagesOptions,
  type NewConversation,
  type NewFaq,
  type NewFaqEntry,
  type NewInboundMessage,
  type NewInbox,
  type NewKnowledgeChunk,
  type NewKnowledgeSource,
  type NewMedia,
  type NewOutboundMessage,
  type NewQuickReply,
  ParentGoneError,
  type QuickReplyPatch,
  type Scoped,
  type SearchHit,
  scoped,
  type WorkspacePatch,
} from "./scoped.ts";
export {
  getWhatsappInbox,
  listWhatsappInboxesWithSession,
  type WhatsappInboxRef,
} from "./whatsapp-service.ts";
