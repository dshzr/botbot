export const VERSION = "0.1.0";
export {
  type AttendantConfig,
  AttendantConfigSchema,
  defaultAttendantConfig,
  UNKNOWN_ANSWER_MESSAGE,
} from "./attendant-config.ts";
export {
  decryptSecret,
  encryptSecret,
  last4,
  loadMasterKeys,
  type MasterKey,
  type MasterKeys,
} from "./crypto.ts";
export {
  type Audience,
  type AudienceInput,
  audienceAllows,
  normalizeE164,
} from "./inbox-rules/audience.ts";
export {
  type BotSkipReason,
  type ConversationState,
  type InboxMode,
  type ShouldBotReplyInput,
  shouldBotReply,
} from "./inbox-rules/gates.ts";
export {
  isUnknownReply,
  keywordHandoff,
  nextUnknownStreak,
  sameMessageText,
  type UnknownTurn,
  unknownStreakTriggers,
} from "./inbox-rules/handoff.ts";
export {
  previousConversationSummary,
  SUMMARY_MAX_CHARS,
  SUMMARY_MAX_MESSAGES,
  type SummaryMessage,
} from "./inbox-rules/lifecycle.ts";
export { renderQuickReply } from "./inbox-rules/quick-reply.ts";
export {
  type InboxSchedule,
  isWithinSchedule,
  type ScheduleRange,
} from "./inbox-rules/schedule.ts";
export {
  MAX_PART_CHARS,
  MAX_TYPING_MS,
  planSend,
  type SendPlan,
  typingBaseMs,
  typingMsFor,
} from "./send-plan.ts";
export {
  isAllowedPublicOrigin,
  isVisitorToken,
  type PublicOriginInput,
  visitorExternalId,
} from "./visitor.ts";
export {
  CONNECTOR_CATALOG,
  type ConnectorCatalogEntry,
  type ConnectorCatalogKind,
  catalogAppEnv,
  normalizeText,
  suggestConnectors,
} from "./connector-catalog.ts";
