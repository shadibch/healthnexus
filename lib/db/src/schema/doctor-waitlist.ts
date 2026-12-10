import { pgTable, serial, text, integer, timestamp } from "drizzle-orm/pg-core";

export const doctorWaitlistTable = pgTable("doctor_waitlist", {
  id: serial("id").primaryKey(),
  doctorId: integer("doctor_id").notNull(),
  patientId: integer("patient_id").notNull(),
  date: text("date").notNull(),         // YYYY-MM-DD, the day they want
  position: integer("position").notNull(), // 1 or 2
  status: text("status").notNull().default("waiting"), // waiting | confirmed | cancelled
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
