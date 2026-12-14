import { index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { workspaces } from "./workspaces.ts";

export const ATTENDANT_STATUSES = ["active", "paused"] as const;

export const attendants = pgTable(
  "attendants",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    avatarUrl: text("avatar_url"),
    status: text("status", { enum: ATTENDANT_STATUSES }).notNull().default("active"),
    // Sem FK (referência circular com attendant_versions); mantido pela aplicação.
    currentVersionId: uuid("current_version_id"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("attendants_workspace_id_idx").on(t.workspaceId)],
);

export const attendantVersions = pgTable(
  "attendant_versions",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    attendantId: uuid("attendant_id")
      .notNull()
      .references(() => attendants.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    config: jsonb("config").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("attendant_versions_workspace_id_idx").on(t.workspaceId),
    unique("attendant_versions_attendant_id_number_uq").on(t.attendantId, t.number),
  ],
);
