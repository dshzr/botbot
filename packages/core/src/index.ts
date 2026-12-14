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
