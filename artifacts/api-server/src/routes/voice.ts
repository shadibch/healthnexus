import { randomUUID } from "node:crypto"; // eslint-disable-line @typescript-eslint/no-unused-vars
import { Router, type IRouter } from "express";
import { and, eq, ilike, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  appointmentsTable,
  appointmentHistoryTable,
  doctorCategoriesTable,
  doctorsTable,
  doctorSchedulesTable,
  doctorUnavailablePeriodsTable,
  patientsTable,
} from "@workspace/db";
import { getDb } from "../lib/tenant";
import { getWhatsappIntegration, integrationRequired } from "../lib/whatsapp-auth";
import { normalizeWhatsappPhone } from "../lib/whatsapp-phone";
import {
  addLocalDays,
  configuredTimeZone,
  localDateText,
  localTimeToUtc,
  minutesOfDay,
  partsInTimeZone,
  validateAndLockSlot,
  weekdayOfDate,
  SchedulingError,
} from "../lib/scheduling";
import { findNearestWithAvailability } from "../lib/whatsapp-time";
import { specializationCondition, isGeneralPracticeRequest } from "../lib/specialization";
import { sendEmail } from "../lib/mailer";
import { createCalendarEvent, deleteCalendarEvent } from "../lib/google-calendar";
import { logger } from "../lib/logger";

const router: IRouter = Router();

function ok(res: any, data: unknown): void {
  res.json({ success: true, data });
}

function fail(res: any, status: number, code: string, message: string): void {
  res.status(status).json({ success: false, error: { code, message } });
}

function getAuth(res: any) {
  if (!integrationRequired(res)) return null;
  return getWhatsappIntegration(res);
}

function phoneDigits(phone: string): string {
  return phone.replace(/\D/g, "");
}

// Match phones stored in any format (local or E.164) by comparing the last 9 digits.
// "+971501234567" and "0501234567" both end in "501234567".
function phoneSuffixCond(col: any, phone: string): any {
  const suffix = phoneDigits(phone).slice(-9);
  return sql`right(regexp_replace(coalesce(${col}, ''), '[^0-9]', '', 'g'), 9) = ${suffix}`;
}

function parseCenterId(raw: unknown, expected: number): boolean {
  const r = z.coerce.number().int().positive().safeParse(raw);
  return r.success && r.data === expected;
}

function doctorFullName(firstName: string, lastName: string | null): string {
  const full = `${firstName} ${lastName ?? ""}`.trim();
  return /^dr\.?\s*/i.test(firstName) ? full : `Dr. ${full}`;
}

function readableDateTime(date: Date, timeZone: string, lang: string): string {
  try {
    return new Intl.DateTimeFormat(lang, {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function encodeSlotKey(doctorId: number, date: string, time: string): string {
  return Buffer.from(JSON.stringify({ d: doctorId, dt: date, t: time })).toString("base64url");
}

function decodeSlotKey(key: string): { d: number; dt: string; t: string } | null {
  try {
    const obj = JSON.parse(Buffer.from(key, "base64url").toString("utf8"));
    if (typeof obj.d !== "number" || typeof obj.dt !== "string" || typeof obj.t !== "string") return null;
    return obj;
  } catch {
    return null;
  }
}

// ── GET /api/voice/availability ───────────────────────────────────────────────

const availabilityQuery = z.object({
  medical_center_id: z.unknown(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  specialization: z.string().max(100).optional(),
  practice_type: z.string().optional()
    .transform(v => v ? v.toLowerCase() : v)
    .pipe(z.enum(["specialist", "consultative"]).optional()),
  doctor_id: z.coerce.number().int().positive().optional(),
  lang: z.string().max(10).optional(),
});

async function handleAvailability(req: any, res: any): Promise<void> {
  const auth = getAuth(res);
  if (!auth) return;
  const src = req.method === "POST" ? req.body : req.query;
  const parsed = availabilityQuery.safeParse(src);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "Provide medical_center_id and date (YYYY-MM-DD)");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }

  try {
    const timeZone = await configuredTimeZone(getDb());
    const lang = parsed.data.lang?.trim() || "en";
    const startDate = parsed.data.date;
    // Search up to 7 days forward so the agent always finds the nearest slot
    const searchDates = Array.from({ length: 8 }, (_, i) => addLocalDays(startDate, i));
    const requestedDayStart = localTimeToUtc(startDate, "00:00", timeZone);
    const searchEnd = localTimeToUtc(addLocalDays(searchDates[searchDates.length - 1], 1), "00:00", timeZone);
    if (!requestedDayStart || !searchEnd) {
      fail(res, 400, "INVALID_DATE", "Date cannot be represented in the clinic timezone");
      return;
    }

    const doctorFilters: any[] = [
      eq(doctorsTable.isAvailable, true),
      or(isNull(doctorsTable.medicalCenterId), eq(doctorsTable.medicalCenterId, auth.medicalCenterId))!,
    ];
    if (parsed.data.doctor_id) doctorFilters.push(eq(doctorsTable.id, parsed.data.doctor_id));
    if (parsed.data.practice_type) doctorFilters.push(
      or(eq(doctorsTable.practiceType, parsed.data.practice_type), isNull(doctorsTable.practiceType))!
    );

    if (parsed.data.specialization) {
      const requested = parsed.data.specialization;
      if (isGeneralPracticeRequest(requested)) {
        const gpCats = await getDb().select({ id: doctorCategoriesTable.id }).from(doctorCategoriesTable)
          .where(or(ilike(doctorCategoriesTable.name, "%general%"), ilike(doctorCategoriesTable.name, "%family%")));
        const gpIds = gpCats.map(c => c.id);
        const catMatch = gpIds.length > 1
          ? inArray(doctorsTable.categoryId, gpIds)
          : gpIds.length === 1 ? eq(doctorsTable.categoryId, gpIds[0]) : undefined;
        doctorFilters.push(specializationCondition(requested, catMatch));
      } else {
        doctorFilters.push(specializationCondition(requested));
      }
    }

    const doctors = await getDb().select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
    }).from(doctorsTable).where(and(...doctorFilters)).limit(50);

    if (doctors.length === 0) {
      ok(res, { date: startDate, searched_through: searchDates[searchDates.length - 1], slots: [] });
      return;
    }

    const doctorIds = doctors.map(d => d.id);
    const schedules = await getDb().select().from(doctorSchedulesTable)
      .where(inArray(doctorSchedulesTable.doctorId, doctorIds));
    // Voice endpoint: only use explicit schedule entries — doctors with no
    // configured working days must not appear as available every day.
    const effectiveSchedules: typeof schedules = [...schedules];

    const blocks = await getDb().select().from(doctorUnavailablePeriodsTable).where(and(
      sql`${doctorUnavailablePeriodsTable.startsAt} < ${searchEnd} AND ${doctorUnavailablePeriodsTable.endsAt} > ${requestedDayStart}`,
      or(isNull(doctorUnavailablePeriodsTable.doctorId), inArray(doctorUnavailablePeriodsTable.doctorId, doctorIds)),
    ));
    const booked = await getDb().select({
      doctorId: appointmentsTable.doctorId,
      start: appointmentsTable.scheduledAt,
      duration: appointmentsTable.durationMinutes,
    }).from(appointmentsTable).where(and(
      inArray(appointmentsTable.doctorId, doctorIds),
      notInArray(appointmentsTable.status, ["cancelled", "no_show"]),
      sql`${appointmentsTable.scheduledAt} < ${searchEnd} AND (${appointmentsTable.scheduledAt} + (${appointmentsTable.durationMinutes} * interval '1 minute')) > ${requestedDayStart}`,
    ));

    const doctorById = new Map(doctors.map(d => [d.id, d]));
    const now = new Date();
    const weekdayFmt = new Intl.DateTimeFormat(lang, { weekday: "long", timeZone });

    const searchResult = findNearestWithAvailability(searchDates, (candidateDate) => {
      const dayStart = localTimeToUtc(candidateDate, "00:00", timeZone);
      const dayEnd = localTimeToUtc(addLocalDays(candidateDate, 1), "00:00", timeZone);
      if (!dayStart || !dayEnd) return [];
      const dayOfWeek = weekdayOfDate(candidateDate);
      const slots: Array<{
        slot_key: string; date: string; weekday: string; time: string;
        doctor_id: number; doctor_name: string;
      }> = [];
      for (const rule of effectiveSchedules) {
        if (rule.dayOfWeek !== dayOfWeek
          || (rule.effectiveFrom && candidateDate < rule.effectiveFrom)
          || (rule.effectiveUntil && candidateDate > rule.effectiveUntil)) continue;
        const startMin = minutesOfDay(rule.startTime);
        const endMin = minutesOfDay(rule.endTime);
        for (let m = startMin; m + rule.slotDurationMinutes <= endMin; m += rule.slotDurationMinutes) {
          const localTime = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
          const start = localTimeToUtc(candidateDate, localTime, timeZone);
          if (!start || start <= now) continue;
          const end = new Date(start.getTime() + rule.slotDurationMinutes * 60_000);
          const doctor = doctorById.get(rule.doctorId);
          if (!doctor) continue;
          const hasBlock = blocks.some(b =>
            (!b.doctorId || b.doctorId === rule.doctorId) && b.startsAt < end && b.endsAt > start);
          const hasBooking = booked.some(b =>
            b.doctorId === rule.doctorId && b.start < end &&
            b.start.getTime() + b.duration * 60_000 > start.getTime());
          if (hasBlock || hasBooking) continue;
          slots.push({
            slot_key: encodeSlotKey(doctor.id, candidateDate, localTime),
            date: candidateDate,
            weekday: weekdayFmt.format(start),
            time: localTime,
            doctor_id: doctor.id,
            doctor_name: doctorFullName(doctor.firstName, doctor.lastName),
          });
        }
      }
      slots.sort((a, b) => a.time.localeCompare(b.time) || a.doctor_id - b.doctor_id);
      return slots;
    });

    ok(res, {
      date: searchResult.date ?? startDate,
      searched_through: searchResult.searchedThrough,
      slots: searchResult.available.slice(0, 10),
    });
  } catch (error) {
    if (error instanceof SchedulingError) {
      fail(res, 400, error.code, error.message);
      return;
    }
    throw error;
  }
}
router.get("/availability", handleAvailability);
router.post("/availability", handleAvailability);

// ── POST /api/voice/patient ───────────────────────────────────────────────────

const patientBody = z.object({
  medical_center_id: z.unknown(),
  phone: z.coerce.string().min(1).max(40),
  first_name: z.string().trim().min(1).max(100).optional(),
  last_name: z.string().trim().min(1).max(100).optional(),
  gender: z.enum(["male", "female", "other"]).optional(),
  date_of_birth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  email: z.string().trim().email().max(254).optional(),
});

router.post("/patient", async (req, res): Promise<void> => {
  const auth = getAuth(res);
  if (!auth) return;
  const parsed = patientBody.safeParse(req.body);
  if (!parsed.success) {
    const fields = parsed.error.issues.map(i => i.path.join(".")).filter(Boolean);
    fail(res, 400, "INVALID_REQUEST", fields.length ? `Missing or invalid: ${fields.join(", ")}` : "phone and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }
  const phone = normalizeWhatsappPhone(parsed.data.phone);
  if (!phone) {
    fail(res, 400, "INVALID_PHONE", "Provide an international phone number with country code, e.g. +971501234567");
    return;
  }

  const phoneCond = phoneSuffixCond(patientsTable.phone, phone);
  const centerCond = or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, auth.medicalCenterId))!;

  const [existing] = await getDb().select({
    id: patientsTable.id,
    firstName: patientsTable.firstName,
    lastName: patientsTable.lastName,
    email: patientsTable.email,
  }).from(patientsTable).where(and(phoneCond, centerCond)).limit(1);

  if (existing) {
    ok(res, {
      registered: true,
      just_created: false,
      patient_id: existing.id,
      name: `${existing.firstName} ${existing.lastName}`.trim(),
      email: existing.email ?? null,
    });
    return;
  }

  // Report which fields are still needed before registration
  const requiredFields = ["first_name", "last_name", "gender", "date_of_birth"] as const;
  const missing = requiredFields.filter(f => !parsed.data[f]);
  if (missing.length > 0) {
    ok(res, { registered: false, patient_id: null, missing });
    return;
  }

  const today = new Date().toISOString().slice(0, 10);
  if (parsed.data.date_of_birth! > today) {
    fail(res, 400, "INVALID_DATE_OF_BIRTH", "date_of_birth must be a past date in YYYY-MM-DD format");
    return;
  }

  const newId = await getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`voice-patient:${phoneDigits(phone)}`}))`);
    // Re-check after lock to avoid race condition
    const [dup] = await tx.select({ id: patientsTable.id }).from(patientsTable)
      .where(and(phoneCond, centerCond)).limit(1);
    if (dup) return dup.id;
    const [row] = await tx.insert(patientsTable).values({
      firstName: parsed.data.first_name!,
      lastName: parsed.data.last_name!,
      gender: parsed.data.gender!,
      dateOfBirth: parsed.data.date_of_birth!,
      phone,
      email: parsed.data.email ?? null,
      medicalCenterId: auth.medicalCenterId,
    }).returning({ id: patientsTable.id });
    return row.id;
  });

  ok(res, {
    registered: true,
    just_created: true,
    patient_id: newId,
    name: `${parsed.data.first_name} ${parsed.data.last_name}`.trim(),
    email: parsed.data.email ?? null,
  });
});

// ── POST /api/voice/book ──────────────────────────────────────────────────────

const bookBody = z.object({
  medical_center_id: z.unknown(),
  slot_key: z.string().min(1),
  patient_id: z.coerce.number().int().positive(),
  phone: z.string().min(1).max(40),
  appointment_type: z.enum(["routine", "follow_up", "emergency"]).default("routine"),
  email_to: z.string().trim().email().max(254).optional(),
  lang: z.string().max(10).optional(),
});

router.post("/book", async (req, res): Promise<void> => {
  const auth = getAuth(res);
  if (!auth) return;
  const parsed = bookBody.safeParse(req.body);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "slot_key, patient_id, phone, and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }

  const slot = decodeSlotKey(parsed.data.slot_key);
  if (!slot) {
    fail(res, 400, "INVALID_SLOT_KEY", "The slot_key is invalid; call check_availability to get a fresh one");
    return;
  }
  const phone = normalizeWhatsappPhone(parsed.data.phone);
  if (!phone) {
    fail(res, 400, "INVALID_PHONE", "Provide an international phone number with country code");
    return;
  }

  let timeZone = "Asia/Dubai";
  try { timeZone = await configuredTimeZone(getDb()); } catch { /* use default */ }

  const scheduledAt = localTimeToUtc(slot.dt, slot.t, timeZone);
  if (!scheduledAt || scheduledAt <= new Date()) {
    fail(res, 400, "SLOT_IN_PAST", "The selected slot is in the past — call check_availability to get a fresh list");
    return;
  }

  const lang = parsed.data.lang?.trim() || "en";

  try {
    const result = await getDb().transaction(async (tx) => {
      const [patient] = await tx.select({
        id: patientsTable.id,
        firstName: patientsTable.firstName,
        lastName: patientsTable.lastName,
        email: patientsTable.email,
      }).from(patientsTable).where(and(
        eq(patientsTable.id, parsed.data.patient_id),
        or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, auth.medicalCenterId))!,
        phoneSuffixCond(patientsTable.phone, phone),
      )).limit(1);
      if (!patient) throw new Error("PATIENT_IDENTITY_MISMATCH");

      const slotInfo = await validateAndLockSlot(tx, { doctorId: slot.d, start: scheduledAt });

      const [doctor] = await tx.select({
        firstName: doctorsTable.firstName,
        lastName: doctorsTable.lastName,
        googleCalendarId: doctorsTable.googleCalendarId,
      }).from(doctorsTable).where(eq(doctorsTable.id, slot.d)).limit(1);
      const docName = doctor
        ? doctorFullName(doctor.firstName, doctor.lastName)
        : `Doctor #${slot.d}`;
      const doctorCalendarId = doctor?.googleCalendarId ?? null;

      // Queue number only matters for same-day appointments
      let queueNumber: number | null = null;
      const localDate = localDateText(partsInTimeZone(scheduledAt, timeZone));
      const today = localDateText(partsInTimeZone(new Date(), timeZone));
      if (localDate === today) {
        const dayStart = localTimeToUtc(today, "00:00", timeZone)!;
        const dayEnd = localTimeToUtc(addLocalDays(today, 1), "00:00", timeZone)!;
        const [q] = await tx.select({ count: sql<number>`count(*)::int` })
          .from(appointmentsTable).where(and(
            sql`${appointmentsTable.scheduledAt} >= ${dayStart} AND ${appointmentsTable.scheduledAt} < ${dayEnd}`,
            notInArray(appointmentsTable.status, ["cancelled", "no_show"]),
          ));
        queueNumber = (q?.count ?? 0) + 1;
      }

      const [appointment] = await tx.insert(appointmentsTable).values({
        patientId: patient.id,
        doctorId: slot.d,
        scheduledAt,
        durationMinutes: slotInfo.durationMinutes,
        source: "whatsapp",
        type: parsed.data.appointment_type,
        status: "scheduled",
        queueNumber,
      }).returning();
      await tx.insert(appointmentHistoryTable).values({
        appointmentId: appointment.id,
        action: "booked",
        source: "whatsapp",
        nextDoctorId: slot.d,
        nextScheduledAt: scheduledAt,
        actorId: auth.id,
      });

      return { appointment, slotInfo, docName, patient, doctorCalendarId };
    });

    const confirmedAt = result.appointment.scheduledAt;
    const readable = readableDateTime(confirmedAt, timeZone, lang);

    // Sync to doctor's Google Calendar (non-blocking, non-fatal)
    if (result.doctorCalendarId) {
      const endAt = new Date(confirmedAt.getTime() + result.slotInfo.durationMinutes * 60_000);
      const eventId = await createCalendarEvent({
        calendarId: result.doctorCalendarId,
        summary: `${result.docName} — ${result.patient.firstName} ${result.patient.lastName}`,
        description: `Patient: ${result.patient.firstName} ${result.patient.lastName}\nType: ${parsed.data.appointment_type}\nBooked via: Voice`,
        startIso: confirmedAt.toISOString(),
        endIso: endAt.toISOString(),
        timeZone,
        attendeeEmail: parsed.data.email_to ?? result.patient.email ?? null,
      });
      if (eventId) {
        await getDb().update(appointmentsTable)
          .set({ googleCalendarEventId: eventId })
          .where(eq(appointmentsTable.id, result.appointment.id));
      }
    }

    const emailTarget = parsed.data.email_to ?? result.patient.email ?? null;
    let emailSent = false;
    if (emailTarget) {
      try {
        await sendEmail({
          to: emailTarget,
          subject: `Appointment Confirmed — ${result.docName}`,
          text: [
            `Your appointment has been confirmed.`,
            ``,
            `Doctor:     ${result.docName}`,
            `Date/Time:  ${readable}`,
            ``,
            `Please arrive 10 minutes early. To cancel or reschedule, call the clinic.`,
          ].join("\n"),
          html: `<p>Your appointment with <strong>${result.docName}</strong> is confirmed.</p><p><strong>${readable}</strong></p><p>Please arrive 10 minutes early. Call the clinic to cancel or reschedule.</p>`,
        });
        emailSent = true;
      } catch (emailErr) {
        logger.warn({ err: emailErr }, "Voice booking: confirmation email failed (non-fatal)");
      }
    }

    ok(res, {
      appointment_id: result.appointment.id,
      doctor_name: result.docName,
      confirmed_at: confirmedAt.toISOString(),
      confirmed_at_readable: readable,
      email_sent: emailSent,
      email_to: emailSent ? emailTarget : null,
    });
  } catch (error) {
    if (error instanceof SchedulingError && error.code === "SLOT_TAKEN") {
      fail(res, 409, "SLOT_TAKEN", "That slot was just taken by someone else. Call check_availability to find the next available slot.");
      return;
    }
    if (error instanceof SchedulingError) {
      fail(res, 400, error.code, error.message);
      return;
    }
    if (error instanceof Error && error.message === "PATIENT_IDENTITY_MISMATCH") {
      fail(res, 403, "PATIENT_IDENTITY_MISMATCH", "Patient ID does not match the provided phone number");
      return;
    }
    logger.error({ err: error }, "Voice booking failed");
    fail(res, 500, "BOOKING_FAILED", "Could not complete the booking — please try again");
  }
});

// ── GET /api/voice/appointments ───────────────────────────────────────────────

const appointmentsQuery = z.object({
  medical_center_id: z.unknown(),
  patient_id: z.coerce.number().int().positive(),
  phone: z.coerce.string().min(1).max(40),
  lang: z.string().max(10).optional(),
});

async function handleAppointments(req: any, res: any): Promise<void> {
  const auth = getAuth(res);
  if (!auth) return;
  const src = req.method === "POST" ? req.body : req.query;
  const parsed = appointmentsQuery.safeParse(src);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "patient_id, phone, and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }
  const phone = normalizeWhatsappPhone(parsed.data.phone);
  if (!phone) {
    fail(res, 400, "INVALID_PHONE", "Invalid phone number");
    return;
  }

  const [patient] = await getDb().select({ id: patientsTable.id }).from(patientsTable).where(and(
    eq(patientsTable.id, parsed.data.patient_id),
    or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, auth.medicalCenterId))!,
    sql`regexp_replace(coalesce(${patientsTable.phone}, ''), '[^0-9]', '', 'g') = ${phoneDigits(phone)}`,
  )).limit(1);
  if (!patient) {
    fail(res, 403, "PATIENT_IDENTITY_MISMATCH", "Patient ID does not match the provided phone number");
    return;
  }

  let timeZone = "Asia/Dubai";
  try { timeZone = await configuredTimeZone(getDb()); } catch { /* use default */ }
  const lang = parsed.data.lang?.trim() || "en";

  const rows = await getDb().select({
    id: appointmentsTable.id,
    scheduledAt: appointmentsTable.scheduledAt,
    status: appointmentsTable.status,
    type: appointmentsTable.type,
    doctorId: appointmentsTable.doctorId,
    doctorFirstName: doctorsTable.firstName,
    doctorLastName: doctorsTable.lastName,
  }).from(appointmentsTable)
    .leftJoin(doctorsTable, eq(appointmentsTable.doctorId, doctorsTable.id))
    .where(and(
      eq(appointmentsTable.patientId, parsed.data.patient_id),
      sql`${appointmentsTable.scheduledAt} >= now()`,
      notInArray(appointmentsTable.status, ["cancelled", "no_show", "completed"]),
    ))
    .orderBy(appointmentsTable.scheduledAt)
    .limit(10);

  ok(res, {
    appointments: rows.map(row => ({
      id: row.id,
      status: row.status,
      type: row.type,
      scheduled_at: row.scheduledAt.toISOString(),
      scheduled_at_readable: readableDateTime(row.scheduledAt, timeZone, lang),
      doctor_name: row.doctorFirstName
        ? doctorFullName(row.doctorFirstName, row.doctorLastName)
        : null,
    })),
  });
}
router.get("/appointments", handleAppointments);
router.post("/appointments", handleAppointments);

// ── POST /api/voice/cancel ────────────────────────────────────────────────────

const cancelBody = z.object({
  medical_center_id: z.unknown(),
  appointment_id: z.coerce.number().int().positive(),
  patient_id: z.coerce.number().int().positive(),
  phone: z.string().min(1).max(40),
  lang: z.string().max(10).optional(),
});

router.post("/cancel", async (req, res): Promise<void> => {
  const auth = getAuth(res);
  if (!auth) return;
  const parsed = cancelBody.safeParse(req.body);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "appointment_id, patient_id, phone, and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }
  const phone = normalizeWhatsappPhone(parsed.data.phone);
  if (!phone) {
    fail(res, 400, "INVALID_PHONE", "Invalid phone number");
    return;
  }

  const [patient] = await getDb().select({ id: patientsTable.id }).from(patientsTable).where(and(
    eq(patientsTable.id, parsed.data.patient_id),
    or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, auth.medicalCenterId))!,
    sql`regexp_replace(coalesce(${patientsTable.phone}, ''), '[^0-9]', '', 'g') = ${phoneDigits(phone)}`,
  )).limit(1);
  if (!patient) {
    fail(res, 403, "PATIENT_IDENTITY_MISMATCH", "Patient ID does not match the provided phone number");
    return;
  }

  let timeZone = "Asia/Dubai";
  try { timeZone = await configuredTimeZone(getDb()); } catch { /* use default */ }
  const lang = parsed.data.lang?.trim() || "en";

  const result = await getDb().transaction(async (tx) => {
    const [row] = await tx.select({
      id: appointmentsTable.id,
      doctorId: appointmentsTable.doctorId,
      scheduledAt: appointmentsTable.scheduledAt,
      status: appointmentsTable.status,
      googleCalendarEventId: appointmentsTable.googleCalendarEventId,
    }).from(appointmentsTable).where(and(
      eq(appointmentsTable.id, parsed.data.appointment_id),
      eq(appointmentsTable.patientId, parsed.data.patient_id),
    )).for("update").limit(1);

    if (!row) return { error: "NOT_FOUND" as const };
    if (row.scheduledAt <= new Date()) return { error: "IN_PAST" as const };
    if (row.status === "cancelled") return { error: "ALREADY_CANCELLED" as const };
    if (!["scheduled", "confirmed"].includes(row.status)) return { error: "CANNOT_CANCEL" as const };

    const [cancelled] = await tx.update(appointmentsTable)
      .set({ status: "cancelled" })
      .where(eq(appointmentsTable.id, row.id))
      .returning({ id: appointmentsTable.id, scheduledAt: appointmentsTable.scheduledAt });
    await tx.insert(appointmentHistoryTable).values({
      appointmentId: row.id,
      action: "cancelled",
      source: "whatsapp",
      previousDoctorId: row.doctorId,
      previousScheduledAt: row.scheduledAt,
      actorId: auth.id,
    });
    return { cancelled, error: null, doctorId: row.doctorId, calendarEventId: row.googleCalendarEventId };
  });

  if (result.error) {
    fail(
      res,
      result.error === "NOT_FOUND" ? 404 : 409,
      result.error,
      result.error === "NOT_FOUND"
        ? "Appointment not found for this patient"
        : result.error === "ALREADY_CANCELLED"
          ? "This appointment is already cancelled"
          : "This appointment cannot be cancelled",
    );
    return;
  }

  // Remove from doctor's Google Calendar (non-fatal)
  if (result.calendarEventId) {
    const [doc] = await getDb().select({ googleCalendarId: doctorsTable.googleCalendarId })
      .from(doctorsTable).where(eq(doctorsTable.id, result.doctorId!)).limit(1);
    if (doc?.googleCalendarId) {
      await deleteCalendarEvent(doc.googleCalendarId, result.calendarEventId);
    }
  }

  ok(res, {
    cancelled: true,
    was_at: result.cancelled!.scheduledAt.toISOString(),
    was_at_readable: readableDateTime(result.cancelled!.scheduledAt, timeZone, lang),
  });
});

export default router;
