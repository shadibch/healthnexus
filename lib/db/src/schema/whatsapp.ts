import { index, integer, pgTable, primaryKey, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";

export const whatsappIntegrationsTable = pgTable("whatsapp_integrations", {
  id: serial("id").primaryKey(),
  medicalCenterId: integer("medical_center_id").notNull(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  tokenPrefix: varchar("token_prefix", { length: 16 }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdByUserId: integer("created_by_user_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const whatsappAuditLogsTable = pgTable("whatsapp_audit_logs", {
  id: serial("id").primaryKey(),
  integrationId: integer("integration_id").notNull(),
  medicalCenterId: integer("medical_center_id").notNull(),
  action: varchar("action", { length: 48 }).notNull(),
  entityType: varchar("entity_type", { length: 48 }).notNull(),
  entityId: integer("entity_id"),
  requestId: varchar("request_id", { length: 255 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("whatsapp_audit_center_created_idx").on(table.medicalCenterId, table.createdAt)]);


export const whatsappPendingAppointmentsTable = pgTable("whatsapp_pending_appointments", {
  medicalCenterId: integer("medical_center_id").notNull(),
  phone: text("phone").notNull(),
  doctorId: text("doctor_id").notNull(),
  doctorName: text("doctor_name").notNull(),
  date: text("date").notNull(),
  hour: text("hour").notNull(),
  minute: text("minute").notNull(),
  language: text("language").notNull().default("ar"),
  status: text("status").notNull().default("AWAITING_REGISTRATION"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.medicalCenterId, table.phone], name: "whatsapp_pending_appointments_pk" })]);

export const whatsappWebhookEventsTable = pgTable("whatsapp_webhook_events", {
  id: serial("id").primaryKey(),
  messageId: varchar("message_id", { length: 255 }).notNull(),
  conversationId: integer("conversation_id").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("whatsapp_webhook_events_message_id_uq").on(table.messageId)]);
