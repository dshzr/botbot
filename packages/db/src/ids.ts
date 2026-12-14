import { v7 } from "uuid";

/** UUID v7 (ordenável por tempo). */
export function newId(): string {
  return v7();
}
