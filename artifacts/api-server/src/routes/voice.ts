import { randomUUID } from "node:crypto"; // eslint-disable-line @typescript-eslint/no-unused-vars
import { Router, type IRouter } from "express";
import { and, asc, eq, ilike, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  appointmentsTable,
  appointmentHistoryTable,
  doctorCategoriesTable,
  doctorWaitlistTable,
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
import { resolveArabicDoctorName, containsArabic } from "../lib/arabic-name";
import { sendEmail } from "../lib/mailer";
import { logger } from "../lib/logger";
import {
  stripDoctorTitle,
  doctorNameRaw,
  doctorNameWithTitle,
  dbDayToIso,
  localizedDayName,
  buildCancelPreviewMessage,
  buildCancelConfirmedMessage,
  buildReschedulePreviewMessage,
  buildRescheduleConfirmedMessage,
  buildScheduleMessage,
  buildNoUpcomingAppointmentMessage,
  buildSlotTakenMessage,
  buildAlreadyCancelledMessage,
} from "../lib/voice-messages";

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

function doctorFullName(
  firstName: string,
  lastName: string | null,
  firstNameAr?: string | null,
  lastNameAr?: string | null,
  lang?: string,
): string {
  const raw = doctorNameRaw(firstName, lastName, firstNameAr, lastNameAr, lang);
  return doctorNameWithTitle(raw, lang ?? "en");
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

// ── Localisation helpers ──────────────────────────────────────────────────────

const SPECIALIZATION_AR: Record<string, string> = {
  "General Practitioner":                            "طبيب عام",
  "Family Medicine Physician":                       "طبيب طب الأسرة",
  "Internal Medicine Physician":                     "طبيب الباطنية",
  "Pediatrician":                                    "طبيب أطفال",
  "Geriatrician":                                    "طبيب كبار السن",
  "Allergist / Immunologist":                        "أخصائي الحساسية والمناعة",
  "Cardiologist":                                    "أخصائي القلب",
  "Dermatologist":                                   "أخصائي الجلدية",
  "Endocrinologist":                                 "أخصائي الغدد الصماء",
  "Gastroenterologist":                              "أخصائي الجهاز الهضمي",
  "Hematologist":                                    "أخصائي أمراض الدم",
  "Infectious Disease Specialist":                   "أخصائي الأمراض المعدية",
  "Nephrologist":                                    "أخصائي الكلى",
  "Neurologist":                                     "أخصائي الأعصاب",
  "Obstetrician / Gynecologist (OB/GYN)":            "أخصائي أمراض النساء والولادة",
  "Oncologist":                                      "أخصائي الأورام",
  "Ophthalmologist":                                 "أخصائي العيون",
  "Otolaryngologist (ENT)":                          "أخصائي الأنف والأذن والحنجرة",
  "Pulmonologist":                                   "أخصائي الرئة",
  "Rheumatologist":                                  "أخصائي الروماتيزم",
  "Urologist":                                       "أخصائي المسالك البولية",
  "General Surgeon":                                 "جراح عام",
  "Cardiothoracic / Cardiovascular Surgeon":         "جراح القلب والصدر",
  "Neurosurgeon":                                    "جراح الأعصاب",
  "Orthopedic Surgeon":                              "جراح العظام",
  "Plastic / Reconstructive Surgeon":                "جراح التجميل والترميم",
  "Vascular Surgeon":                                "جراح الأوعية الدموية",
  "Psychiatrist":                                    "طبيب نفسي",
  "Physical Medicine & Rehabilitation Physician":    "طبيب الطب الطبيعي وإعادة التأهيل",
  "Pain Management Specialist":                      "أخصائي علاج الألم",
  "Sports Medicine Physician":                       "طبيب الطب الرياضي",
  "Anesthesiologist":                                "طبيب التخدير",
  "Critical Care / Intensivist":                     "أخصائي العناية المركزة",
  "Emergency Medicine Physician":                    "طبيب الطوارئ",
  "Medical Geneticist":                              "أخصائي الوراثة الطبية",
  "Pathologist":                                     "أخصائي علم الأمراض",
  "Radiologist":                                     "أخصائي الأشعة",
  "Occupational & Preventive Medicine Physician":    "طبيب الطب الوقائي والمهني",
  "Specialist":                                      "أخصائي",
  "Senior Specialist":                               "أخصائي أول",
  "Consultant":                                      "استشاري",
};

function localizeSpecialization(spec: string, lang: string): string {
  if (!lang.startsWith("ar")) return spec;
  return SPECIALIZATION_AR[spec] ?? spec;
}

function localizePracticeType(type: string | null, lang: string): string | null {
  if (!type) return null;
  if (!lang.startsWith("ar")) return type;
  if (type === "specialist") return "أخصائي";
  if (type === "consultative") return "استشاري";
  return type;
}

// ── GET /api/voice/availability ───────────────────────────────────────────────

// Name particles that appear in compound names but should not be treated as
// significant name parts when filtering doctors (e.g. "AL" in "Fadi AL Sioufi").
const LATIN_NAME_PARTICLES = new Set([
  "al", "el", "abu", "bin", "bint", "ibn", "bou",
  "van", "von", "de", "di", "du", "le", "la",
]);

// Levenshtein distance — used for fuzzy Latin name matching.
function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
  return dp[m][n];
}

// Returns true when every search part fuzzy-matches at least one word in the
// doctor's full name.  Allows up to 2 edits for longer words (e.g. Sarah/Sara,
// Mansouri/Mansury, Ahmad/Ahmed) and 1 edit for 4–5-char words.
function fuzzyNameMatch(firstName: string, lastName: string | null, parts: string[]): boolean {
  const docWords = `${firstName} ${lastName ?? ""}`.toLowerCase().trim().split(/\s+/);
  return parts.every(part => {
    const maxDist = part.length >= 6 ? 2 : part.length >= 4 ? 1 : 0;
    return docWords.some(w =>
      w.includes(part) || part.includes(w) || levenshtein(part, w) <= maxDist,
    );
  });
}

// make.com (and similar automation tools) send absent optional params as empty
// strings (""). Zod treats "" as a present value, so "" fails number coercion
// and regex checks. emptyToUndefined converts "" / null to undefined first so
// downstream validators see the field as simply absent.
function emptyToUndefined(v: unknown): unknown {
  return v === "" || v === null ? undefined : v;
}

// ── Shared helper: find the nearest upcoming appointment for a phone number ───

interface UpcomingAppointment {
  appointmentId: number;
  doctorId: number | null;
  scheduledAt: Date;
  status: string;
  type: string | null;
  doctorFirstName: string | null;
  doctorLastName: string | null;
  doctorFirstNameAr: string | null;
  doctorLastNameAr: string | null;
  patientId: number;
}

async function findUpcomingAppointmentByPhone(
  phone: string,
  medicalCenterId: number,
  appointmentId?: number,
): Promise<UpcomingAppointment | null> {
  const [patient] = await getDb()
    .select({ id: patientsTable.id })
    .from(patientsTable)
    .where(and(
      phoneSuffixCond(patientsTable.phone, phone),
      or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, medicalCenterId))!,
    ))
    .limit(1);
  if (!patient) return null;

  const conditions: any[] = [
    eq(appointmentsTable.patientId, patient.id),
    sql`${appointmentsTable.scheduledAt} >= now()`,
    notInArray(appointmentsTable.status, ["cancelled", "no_show", "completed"]),
  ];
  if (appointmentId !== undefined) conditions.push(eq(appointmentsTable.id, appointmentId));

  const [row] = await getDb()
    .select({
      appointmentId: appointmentsTable.id,
      doctorId: appointmentsTable.doctorId,
      scheduledAt: appointmentsTable.scheduledAt,
      status: appointmentsTable.status,
      type: appointmentsTable.type,
      doctorFirstName: doctorsTable.firstName,
      doctorLastName: doctorsTable.lastName,
      doctorFirstNameAr: doctorsTable.firstNameAr,
      doctorLastNameAr: doctorsTable.lastNameAr,
    })
    .from(appointmentsTable)
    .leftJoin(doctorsTable, eq(appointmentsTable.doctorId, doctorsTable.id))
    .where(and(...conditions))
    .orderBy(asc(appointmentsTable.scheduledAt))
    .limit(1);

  if (!row) return null;
  return { ...row, patientId: patient.id };
}

const availabilityQuery = z.object({
  medical_center_id: z.unknown(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  specialization: z.preprocess(emptyToUndefined, z.string().max(100).optional()),
  practice_type: z.preprocess(
    v => (v === "" || v === null) ? undefined : (typeof v === "string" ? v.toLowerCase() : v),
    z.enum(["specialist", "consultative"]).optional(),
  ),
  doctor_id: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().optional()),
  lang: z.preprocess(emptyToUndefined, z.string().max(10).optional()),
  // Doctor name in any language (Arabic supported); resolved to English variants.
  doctor_name: z.preprocess(emptyToUndefined, z.string().trim().max(200).optional()),
  // Check a specific slot time (HH:MM). Returns requested_time_available + nearest_slot.
  time: z.preprocess(emptyToUndefined, z.string().regex(/^\d{2}:\d{2}$/).optional()),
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

    // ── Doctor name filter ────────────────────────────────────────────────────
    // baseFilters holds everything except the name condition so the fuzzy
    // fallback can re-run with only the non-name constraints.
    const baseFilters = [...doctorFilters];
    let latinSearchParts: string[] = []; // kept for the fuzzy in-JS pass

    if (parsed.data.doctor_name) {
      const rawName = parsed.data.doctor_name;
      if (containsArabic(rawName)) {
        const nameParts = resolveArabicDoctorName(rawName);
        if (nameParts.length === 0) {
          ok(res, { date: startDate, searched_through: startDate, nearest_slot: null, doctor_not_found: true, slots: [] });
          return;
        }
        const nameConds = [
          ...nameParts.flatMap(v => [
            ilike(doctorsTable.firstName, `%${v}%`),
            ilike(doctorsTable.lastName, `%${v}%`),
          ]),
          ilike(doctorsTable.firstNameAr, `%${rawName}%`),
          ilike(doctorsTable.lastNameAr, `%${rawName}%`),
        ];
        doctorFilters.push(or(...nameConds)!);
      } else {
        // Latin: strip particles then AND each significant part.
        const parts = rawName.trim().split(/[\s-]+/)
          .map(p => p.toLowerCase())
          .filter(p => p.length >= 2 && !LATIN_NAME_PARTICLES.has(p));
        if (parts.length === 0) {
          ok(res, { date: startDate, searched_through: startDate, nearest_slot: null, doctor_not_found: true, slots: [] });
          return;
        }
        latinSearchParts = parts;
        for (const p of parts) {
          doctorFilters.push(or(
            ilike(doctorsTable.firstName, `%${p}%`),
            ilike(doctorsTable.lastName, `%${p}%`),
          )!);
        }
      }
    }

    let doctors = await getDb().select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
      firstNameAr: doctorsTable.firstNameAr,
      lastNameAr: doctorsTable.lastNameAr,
      specialization: doctorsTable.specialization,
      practiceType: doctorsTable.practiceType,
    }).from(doctorsTable).where(and(...doctorFilters)).limit(50);

    // Fuzzy fallback: exact ilike found nothing and a Latin name was provided →
    // fetch the full doctor list (base filters only) and filter in JS with
    // Levenshtein so variants like "Sarah"/"Sara" or "Mansouri"/"Mansury" match.
    if (doctors.length === 0 && latinSearchParts.length > 0) {
      const all = await getDb().select({
        id: doctorsTable.id,
        firstName: doctorsTable.firstName,
        lastName: doctorsTable.lastName,
        firstNameAr: doctorsTable.firstNameAr,
        lastNameAr: doctorsTable.lastNameAr,
        specialization: doctorsTable.specialization,
        practiceType: doctorsTable.practiceType,
      }).from(doctorsTable).where(and(...baseFilters)).limit(200);
      doctors = all.filter(d => fuzzyNameMatch(d.firstName, d.lastName, latinSearchParts));
    }

    if (doctors.length === 0) {
      // Distinguish "doctor does not exist in the system" from "no slots available".
      // doctor_not_found is true only when the caller explicitly named a doctor
      // (by name or ID) and that doctor was not found — not when a specialization
      // filter simply has no matching doctors.
      const doctorNotFound = !!(parsed.data.doctor_name || parsed.data.doctor_id);
      ok(res, {
        date: startDate,
        searched_through: searchDates[searchDates.length - 1],
        nearest_slot: null,
        no_slots_on_requested_date: false,
        doctor_not_found: doctorNotFound,
        slots: [],
      });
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
        doctor_specialty: string; practice_type: string | null;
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
            doctor_name: doctorFullName(doctor.firstName, doctor.lastName, doctor.firstNameAr, doctor.lastNameAr, lang),
            doctor_specialty: localizeSpecialization(doctor.specialization, lang),
            practice_type: localizePracticeType(doctor.practiceType, lang),
          });
        }
      }
      slots.sort((a, b) => a.time.localeCompare(b.time) || a.doctor_id - b.doctor_id);
      return slots;
    });

    // Compute nearest_slot and, when a specific time was requested, check it.
    const requestedTime = parsed.data.time;
    let nearestSlot = searchResult.available[0] ?? null;
    let requestedTimeAvailable: boolean | undefined;

    if (requestedTime) {
      if (searchResult.date === startDate) {
        const exactSlot = searchResult.available.find(s => s.time === requestedTime);
        requestedTimeAvailable = !!exactSlot;
        // nearest_slot: the requested slot if available; otherwise the next slot
        // after the requested time (same day) or the first slot on the next day.
        nearestSlot = exactSlot
          ?? searchResult.available.find(s => s.time > requestedTime)
          ?? searchResult.available[0]
          ?? null;
      } else {
        // No slots at all on startDate — requested time is definitely unavailable.
        requestedTimeAvailable = false;
        nearestSlot = searchResult.available[0] ?? null;
      }
    }

    // true when the nearest slot is on a DIFFERENT day than the one requested
    // (i.e. the requested date had no future slots — past-EOD or fully booked).
    // make.com uses this to say "nothing today, next available is tomorrow at …"
    // instead of a bare "9:00" that the patient would assume is today.
    const noSlotsOnRequestedDate = searchResult.date !== startDate;

    ok(res, {
      date: searchResult.date ?? startDate,
      searched_through: searchResult.searchedThrough,
      nearest_slot: nearestSlot,
      no_slots_on_requested_date: noSlotsOnRequestedDate,
      ...(requestedTime !== undefined && {
        requested_time: requestedTime,
        requested_time_available: requestedTimeAvailable ?? false,
      }),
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
        firstNameAr: doctorsTable.firstNameAr,
        lastNameAr: doctorsTable.lastNameAr,
      }).from(doctorsTable).where(eq(doctorsTable.id, slot.d)).limit(1);
      const docName = doctor
        ? doctorFullName(doctor.firstName, doctor.lastName, doctor.firstNameAr, doctor.lastNameAr, lang)
        : `Doctor #${slot.d}`;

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

      return { appointment, slotInfo, docName, patient };
    });

    const confirmedAt = result.appointment.scheduledAt;
    const readable = readableDateTime(confirmedAt, timeZone, lang);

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
    doctorFirstNameAr: doctorsTable.firstNameAr,
    doctorLastNameAr: doctorsTable.lastNameAr,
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
        ? doctorFullName(row.doctorFirstName, row.doctorLastName, row.doctorFirstNameAr, row.doctorLastNameAr, lang)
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
    return { cancelled, error: null };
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

  ok(res, {
    cancelled: true,
    was_at: result.cancelled!.scheduledAt.toISOString(),
    was_at_readable: readableDateTime(result.cancelled!.scheduledAt, timeZone, lang),
  });
});

// ── POST /api/voice/reserve ───────────────────────────────────────────────────
// Add a patient to the doctor's waitlist for a given day (max 2 per doctor/day).

const reserveBody = z.object({
  medical_center_id: z.unknown(),
  patient_id: z.coerce.number().int().positive(),
  phone: z.string().min(1).max(40),
  doctor_id: z.coerce.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(500).optional(),
});

router.post("/reserve", async (req, res): Promise<void> => {
  const auth = getAuth(res);
  if (!auth) return;
  const parsed = reserveBody.safeParse(req.body);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "patient_id, phone, doctor_id, date, and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }
  const phone = normalizeWhatsappPhone(parsed.data.phone);
  if (!phone) {
    fail(res, 400, "INVALID_PHONE", "Provide an international phone number with country code");
    return;
  }

  const [patient] = await getDb().select({ id: patientsTable.id }).from(patientsTable).where(and(
    eq(patientsTable.id, parsed.data.patient_id),
    or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, auth.medicalCenterId))!,
    phoneSuffixCond(patientsTable.phone, phone),
  )).limit(1);
  if (!patient) {
    fail(res, 403, "PATIENT_IDENTITY_MISMATCH", "Patient ID does not match the provided phone number");
    return;
  }

  const [doctor] = await getDb().select({
    id: doctorsTable.id,
    firstName: doctorsTable.firstName,
    lastName: doctorsTable.lastName,
    firstNameAr: doctorsTable.firstNameAr,
    lastNameAr: doctorsTable.lastNameAr,
  }).from(doctorsTable).where(and(
    eq(doctorsTable.id, parsed.data.doctor_id),
    or(isNull(doctorsTable.medicalCenterId), eq(doctorsTable.medicalCenterId, auth.medicalCenterId))!,
  )).limit(1);
  if (!doctor) {
    fail(res, 404, "DOCTOR_NOT_FOUND", "Doctor not found");
    return;
  }

  const result = await getDb().transaction(async (tx) => {
    // Serialise concurrent reserve requests for this doctor/date pair.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`waitlist:${parsed.data.doctor_id}:${parsed.data.date}`}))`);

    const existing = await tx.select({
      id: doctorWaitlistTable.id,
      patientId: doctorWaitlistTable.patientId,
      position: doctorWaitlistTable.position,
    }).from(doctorWaitlistTable).where(and(
      eq(doctorWaitlistTable.doctorId, parsed.data.doctor_id),
      eq(doctorWaitlistTable.date, parsed.data.date),
      eq(doctorWaitlistTable.status, "waiting"),
    )).orderBy(asc(doctorWaitlistTable.position));

    const alreadyIn = existing.find(e => e.patientId === parsed.data.patient_id);
    if (alreadyIn) {
      return { kind: "already_reserved" as const, position: alreadyIn.position, reserve_count: existing.length };
    }
    if (existing.length >= 2) {
      return { kind: "full" as const, reserve_count: existing.length };
    }

    const position = existing.length + 1;
    await tx.insert(doctorWaitlistTable).values({
      doctorId: parsed.data.doctor_id,
      patientId: parsed.data.patient_id,
      date: parsed.data.date,
      position,
      status: "waiting",
      notes: parsed.data.notes ?? null,
    });
    return { kind: "added" as const, position, reserve_count: position };
  });

  const docName = doctorFullName(doctor.firstName, doctor.lastName, doctor.firstNameAr, doctor.lastNameAr);
  if (result.kind === "full") {
    ok(res, { reserved: false, reason: "WAITLIST_FULL", reserve_count: result.reserve_count, doctor_name: docName });
    return;
  }
  ok(res, {
    reserved: true,
    already_reserved: result.kind === "already_reserved",
    position: result.position,
    reserve_count: result.reserve_count,
    doctor_name: docName,
    date: parsed.data.date,
  });
});

// ── GET /api/voice/waitlist ───────────────────────────────────────────────────
// Check the current waitlist state for a doctor on a given day.

const waitlistQuery = z.object({
  medical_center_id: z.unknown(),
  doctor_id: z.coerce.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

async function handleWaitlist(req: any, res: any): Promise<void> {
  const auth = getAuth(res);
  if (!auth) return;
  const src = req.method === "POST" ? req.body : req.query;
  const parsed = waitlistQuery.safeParse(src);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "doctor_id, date, and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }

  const [doctor] = await getDb().select({
    firstName: doctorsTable.firstName,
    lastName: doctorsTable.lastName,
    firstNameAr: doctorsTable.firstNameAr,
    lastNameAr: doctorsTable.lastNameAr,
  }).from(doctorsTable).where(eq(doctorsTable.id, parsed.data.doctor_id)).limit(1);

  const entries = await getDb().select({
    id: doctorWaitlistTable.id,
    patientId: doctorWaitlistTable.patientId,
    position: doctorWaitlistTable.position,
    createdAt: doctorWaitlistTable.createdAt,
  }).from(doctorWaitlistTable).where(and(
    eq(doctorWaitlistTable.doctorId, parsed.data.doctor_id),
    eq(doctorWaitlistTable.date, parsed.data.date),
    eq(doctorWaitlistTable.status, "waiting"),
  )).orderBy(asc(doctorWaitlistTable.position));

  ok(res, {
    doctor_id: parsed.data.doctor_id,
    doctor_name: doctor ? doctorFullName(doctor.firstName, doctor.lastName, doctor.firstNameAr, doctor.lastNameAr) : null,
    date: parsed.data.date,
    reserve_count: entries.length,
    can_reserve: entries.length < 2,
    entries: entries.map(e => ({
      patient_id: e.patientId,
      position: e.position,
      created_at: e.createdAt.toISOString(),
    })),
  });
}
router.get("/waitlist", handleWaitlist);
router.post("/waitlist", handleWaitlist);

// ── GET /api/voice/my-appointments ───────────────────────────────────────────
// Phone-only appointment lookup — no patient_id required.
// Used as the first step of a cancel or reschedule flow.

const myAppointmentsQuery = z.object({
  medical_center_id: z.unknown(),
  phone: z.coerce.string().min(1).max(40),
  lang: z.preprocess(emptyToUndefined, z.string().max(10).optional()),
});

async function handleMyAppointments(req: any, res: any): Promise<void> {
  const auth = getAuth(res);
  if (!auth) return;
  const src = req.method === "POST" ? req.body : req.query;
  const parsed = myAppointmentsQuery.safeParse(src);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "phone and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }
  const phone = normalizeWhatsappPhone(parsed.data.phone);
  if (!phone) {
    fail(res, 400, "INVALID_PHONE", "Provide an international phone number with country code");
    return;
  }

  const [patient] = await getDb()
    .select({ id: patientsTable.id })
    .from(patientsTable)
    .where(and(
      phoneSuffixCond(patientsTable.phone, phone),
      or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, auth.medicalCenterId))!,
    ))
    .limit(1);

  if (!patient) {
    ok(res, { patient_found: false, appointments: [] });
    return;
  }

  let timeZone = "Asia/Dubai";
  try { timeZone = await configuredTimeZone(getDb()); } catch { /* use default */ }
  const lang = parsed.data.lang?.trim() || "en";

  const rows = await getDb()
    .select({
      id: appointmentsTable.id,
      scheduledAt: appointmentsTable.scheduledAt,
      status: appointmentsTable.status,
      type: appointmentsTable.type,
      doctorFirstName: doctorsTable.firstName,
      doctorLastName: doctorsTable.lastName,
      doctorFirstNameAr: doctorsTable.firstNameAr,
      doctorLastNameAr: doctorsTable.lastNameAr,
    })
    .from(appointmentsTable)
    .leftJoin(doctorsTable, eq(appointmentsTable.doctorId, doctorsTable.id))
    .where(and(
      eq(appointmentsTable.patientId, patient.id),
      sql`${appointmentsTable.scheduledAt} >= now()`,
      notInArray(appointmentsTable.status, ["cancelled", "no_show", "completed"]),
    ))
    .orderBy(appointmentsTable.scheduledAt)
    .limit(10);

  ok(res, {
    patient_found: true,
    patient_id: patient.id,
    appointments: rows.map(row => ({
      appointment_id: row.id,
      status: row.status,
      type: row.type,
      scheduled_at: row.scheduledAt.toISOString(),
      scheduled_at_readable: readableDateTime(row.scheduledAt, timeZone, lang),
      doctor_name: row.doctorFirstName
        ? doctorFullName(row.doctorFirstName, row.doctorLastName, row.doctorFirstNameAr, row.doctorLastNameAr, lang)
        : null,
    })),
  });
}
router.get("/my-appointments", handleMyAppointments);
router.post("/my-appointments", handleMyAppointments);

// ── POST /api/voice/cancel-by-phone ──────────────────────────────────────────
// Cancel by phone + appointment_id — no patient_id required.
// Pass confirmed=false (default) to get a confirmation prompt back;
// pass confirmed=true to execute the cancellation.

const cancelByPhoneBody = z.object({
  medical_center_id: z.unknown(),
  phone: z.string().min(1).max(40),
  appointment_id: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().optional()),
  confirmed: z.boolean().default(false),
  lang: z.preprocess(emptyToUndefined, z.string().max(10).optional()),
});

router.post("/cancel-by-phone", async (req, res): Promise<void> => {
  const auth = getAuth(res);
  if (!auth) return;
  const parsed = cancelByPhoneBody.safeParse(req.body);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "phone and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }
  const phone = normalizeWhatsappPhone(parsed.data.phone);
  if (!phone) {
    fail(res, 400, "INVALID_PHONE", "Provide an international phone number with country code");
    return;
  }

  let timeZone = "Asia/Dubai";
  try { timeZone = await configuredTimeZone(getDb()); } catch { /* use default */ }
  const lang = parsed.data.lang?.trim() || "en";

  if (!parsed.data.confirmed) {
    // Preview: find nearest upcoming appointment automatically
    const appt = await findUpcomingAppointmentByPhone(phone, auth.medicalCenterId);
    if (!appt) {
      // Distinguish no patient vs no appointment
      const [patient] = await getDb()
        .select({ id: patientsTable.id })
        .from(patientsTable)
        .where(and(
          phoneSuffixCond(patientsTable.phone, phone),
          or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, auth.medicalCenterId))!,
        ))
        .limit(1);
      if (!patient) {
        fail(res, 404, "PATIENT_NOT_FOUND", "No patient found for this phone number");
        return;
      }
      ok(res, {
        appointment_id: null,
        message: buildNoUpcomingAppointmentMessage(lang),
      });
      return;
    }

    const docRaw = appt.doctorFirstName
      ? doctorNameRaw(appt.doctorFirstName, appt.doctorLastName, appt.doctorFirstNameAr, appt.doctorLastNameAr, lang)
      : `Doctor #${appt.doctorId}`;

    ok(res, {
      appointment_id: appt.appointmentId,
      doctor_name: docRaw,
      scheduled_at: appt.scheduledAt.toISOString(),
      message: buildCancelPreviewMessage(docRaw, appt.scheduledAt, timeZone, lang),
    });
    return;
  }

  // Confirm: appointment_id required
  if (!parsed.data.appointment_id) {
    fail(res, 400, "MISSING_APPOINTMENT_ID", "appointment_id is required for confirmed=true");
    return;
  }

  const appt = await findUpcomingAppointmentByPhone(phone, auth.medicalCenterId, parsed.data.appointment_id);
  if (!appt) {
    fail(res, 404, "NOT_FOUND", "Appointment not found or already past for this patient");
    return;
  }

  const docRaw = appt.doctorFirstName
    ? doctorNameRaw(appt.doctorFirstName, appt.doctorLastName, appt.doctorFirstNameAr, appt.doctorLastNameAr, lang)
    : `Doctor #${appt.doctorId}`;

  if (appt.status === "cancelled") {
    ok(res, {
      appointment_id: appt.appointmentId,
      status: "cancelled",
      message: buildAlreadyCancelledMessage(docRaw, appt.scheduledAt, timeZone, lang),
    });
    return;
  }

  if (!["scheduled", "confirmed"].includes(appt.status)) {
    fail(res, 409, "CANNOT_CANCEL", "This appointment cannot be cancelled");
    return;
  }

  await getDb().transaction(async (tx) => {
    await tx.update(appointmentsTable)
      .set({ status: "cancelled" })
      .where(eq(appointmentsTable.id, appt.appointmentId));
    await tx.insert(appointmentHistoryTable).values({
      appointmentId: appt.appointmentId,
      action: "cancelled",
      source: "whatsapp",
      previousDoctorId: appt.doctorId,
      previousScheduledAt: appt.scheduledAt,
      actorId: auth.id,
    });
  });

  ok(res, {
    appointment_id: appt.appointmentId,
    status: "cancelled",
    message: buildCancelConfirmedMessage(docRaw, appt.scheduledAt, timeZone, lang),
  });
});

// ── POST /api/voice/reschedule ────────────────────────────────────────────────
// Atomic cancel-old + book-new by phone — no patient_id required.
// Pass confirmed=false (default) to get a confirmation prompt back;
// pass confirmed=true to execute.

const rescheduleBody = z.object({
  medical_center_id: z.unknown(),
  phone: z.string().min(1).max(40),
  slot_key: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  new_slot_key: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  appointment_id: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().optional()),
  confirmed: z.boolean().default(false),
  lang: z.preprocess(emptyToUndefined, z.string().max(10).optional()),
});

router.post("/reschedule", async (req, res): Promise<void> => {
  const auth = getAuth(res);
  if (!auth) return;
  const parsed = rescheduleBody.safeParse(req.body);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "phone, slot_key (or new_slot_key), and medical_center_id are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }
  const phone = normalizeWhatsappPhone(parsed.data.phone);
  if (!phone) {
    fail(res, 400, "INVALID_PHONE", "Provide an international phone number with country code");
    return;
  }

  const slotKeyRaw = parsed.data.slot_key ?? parsed.data.new_slot_key;
  if (!slotKeyRaw) {
    fail(res, 400, "MISSING_SLOT_KEY", "Provide slot_key or new_slot_key");
    return;
  }

  const newSlot = decodeSlotKey(slotKeyRaw);
  if (!newSlot) {
    fail(res, 400, "INVALID_SLOT_KEY", "slot_key is invalid; call check_availability to get a fresh one");
    return;
  }

  let timeZone = "Asia/Dubai";
  try { timeZone = await configuredTimeZone(getDb()); } catch { /* use default */ }

  const newScheduledAt = localTimeToUtc(newSlot.dt, newSlot.t, timeZone);
  if (!newScheduledAt || newScheduledAt <= new Date()) {
    fail(res, 400, "SLOT_IN_PAST", "The new slot is in the past — call check_availability for a fresh list");
    return;
  }

  const lang = parsed.data.lang?.trim() || "en";

  if (!parsed.data.confirmed) {
    // Preview: find nearest upcoming appointment automatically
    const oldAppt = await findUpcomingAppointmentByPhone(phone, auth.medicalCenterId);
    if (!oldAppt) {
      const [patient] = await getDb()
        .select({ id: patientsTable.id })
        .from(patientsTable)
        .where(and(
          phoneSuffixCond(patientsTable.phone, phone),
          or(isNull(patientsTable.medicalCenterId), eq(patientsTable.medicalCenterId, auth.medicalCenterId))!,
        ))
        .limit(1);
      if (!patient) {
        fail(res, 404, "PATIENT_NOT_FOUND", "No patient found for this phone number");
        return;
      }
      ok(res, {
        old_appointment: null,
        message: buildNoUpcomingAppointmentMessage(lang),
      });
      return;
    }

    if (!["scheduled", "confirmed"].includes(oldAppt.status)) {
      fail(res, 409, "CANNOT_RESCHEDULE", "This appointment cannot be rescheduled");
      return;
    }

    const [newDoc] = await getDb()
      .select({ firstName: doctorsTable.firstName, lastName: doctorsTable.lastName, firstNameAr: doctorsTable.firstNameAr, lastNameAr: doctorsTable.lastNameAr })
      .from(doctorsTable)
      .where(eq(doctorsTable.id, newSlot.d))
      .limit(1);

    // Check slot availability before showing preview
    const newEnd = new Date(newScheduledAt.getTime() + 30 * 60_000); // approx
    const conflicting = await getDb()
      .select({ id: appointmentsTable.id })
      .from(appointmentsTable)
      .where(and(
        eq(appointmentsTable.doctorId, newSlot.d),
        notInArray(appointmentsTable.status, ["cancelled", "no_show"]),
        sql`${appointmentsTable.scheduledAt} < ${newEnd} AND (${appointmentsTable.scheduledAt} + (${appointmentsTable.durationMinutes} * interval '1 minute')) > ${newScheduledAt}`,
      ))
      .limit(1);
    if (conflicting.length > 0) {
      ok(res, {
        old_appointment: null,
        new_slot: null,
        message: buildSlotTakenMessage(lang),
      });
      return;
    }

    const oldDocRaw = oldAppt.doctorFirstName
      ? doctorNameRaw(oldAppt.doctorFirstName, oldAppt.doctorLastName, oldAppt.doctorFirstNameAr, oldAppt.doctorLastNameAr, lang)
      : `Doctor #${oldAppt.doctorId}`;
    const newDocRaw = newDoc
      ? doctorNameRaw(newDoc.firstName, newDoc.lastName, newDoc.firstNameAr, newDoc.lastNameAr, lang)
      : `Doctor #${newSlot.d}`;

    ok(res, {
      old_appointment: {
        id: oldAppt.appointmentId,
        doctor_name: oldDocRaw,
        scheduled_at: oldAppt.scheduledAt.toISOString(),
      },
      new_slot: {
        slot_key: slotKeyRaw,
        doctor_id: newSlot.d,
        doctor_name: newDocRaw,
        date: newSlot.dt,
        time: newSlot.t,
        scheduled_at: newScheduledAt.toISOString(),
      },
      message: buildReschedulePreviewMessage(oldDocRaw, oldAppt.scheduledAt, newDocRaw, newScheduledAt, timeZone, lang),
    });
    return;
  }

  // Confirm: appointment_id required
  if (!parsed.data.appointment_id) {
    fail(res, 400, "MISSING_APPOINTMENT_ID", "appointment_id is required for confirmed=true");
    return;
  }

  const oldAppt = await findUpcomingAppointmentByPhone(phone, auth.medicalCenterId, parsed.data.appointment_id);
  if (!oldAppt) {
    fail(res, 404, "NOT_FOUND", "Appointment not found or already past for this patient");
    return;
  }
  if (!["scheduled", "confirmed"].includes(oldAppt.status)) {
    fail(res, 409, "CANNOT_RESCHEDULE", "This appointment cannot be rescheduled");
    return;
  }

  const [newDoc] = await getDb()
    .select({ firstName: doctorsTable.firstName, lastName: doctorsTable.lastName, firstNameAr: doctorsTable.firstNameAr, lastNameAr: doctorsTable.lastNameAr })
    .from(doctorsTable)
    .where(eq(doctorsTable.id, newSlot.d))
    .limit(1);

  const oldDocRaw = oldAppt.doctorFirstName
    ? doctorNameRaw(oldAppt.doctorFirstName, oldAppt.doctorLastName, oldAppt.doctorFirstNameAr, oldAppt.doctorLastNameAr, lang)
    : `Doctor #${oldAppt.doctorId}`;
  const newDocRaw = newDoc
    ? doctorNameRaw(newDoc.firstName, newDoc.lastName, newDoc.firstNameAr, newDoc.lastNameAr, lang)
    : `Doctor #${newSlot.d}`;

  try {
    const result = await getDb().transaction(async (tx) => {
      await tx.update(appointmentsTable)
        .set({ status: "cancelled" })
        .where(eq(appointmentsTable.id, oldAppt.appointmentId));
      await tx.insert(appointmentHistoryTable).values({
        appointmentId: oldAppt.appointmentId,
        action: "cancelled",
        source: "whatsapp",
        previousDoctorId: oldAppt.doctorId,
        previousScheduledAt: oldAppt.scheduledAt,
        actorId: auth.id,
      });

      const slotInfo = await validateAndLockSlot(tx, { doctorId: newSlot.d, start: newScheduledAt });

      const [newAppt] = await tx.insert(appointmentsTable).values({
        patientId: oldAppt.patientId,
        doctorId: newSlot.d,
        scheduledAt: newScheduledAt,
        durationMinutes: slotInfo.durationMinutes,
        source: "whatsapp",
        type: oldAppt.type ?? undefined,
        status: "scheduled",
        queueNumber: null,
      }).returning();
      await tx.insert(appointmentHistoryTable).values({
        appointmentId: newAppt.id,
        action: "booked",
        source: "whatsapp",
        nextDoctorId: newSlot.d,
        nextScheduledAt: newScheduledAt,
        actorId: auth.id,
      });

      return { newAppt };
    });

    ok(res, {
      appointment_id: result.newAppt.id,
      old_scheduled_at: oldAppt.scheduledAt.toISOString(),
      new_scheduled_at: newScheduledAt.toISOString(),
      doctor_name: newDocRaw,
      message: buildRescheduleConfirmedMessage(newDocRaw, newScheduledAt, timeZone, lang),
    });
  } catch (error) {
    if (error instanceof SchedulingError && error.code === "SLOT_TAKEN") {
      fail(res, 409, "SLOT_TAKEN", buildSlotTakenMessage(lang));
      return;
    }
    if (error instanceof SchedulingError) {
      fail(res, 400, error.code, error.message);
      return;
    }
    logger.error({ err: error }, "Voice reschedule failed");
    fail(res, 500, "RESCHEDULE_FAILED", "Could not complete the reschedule — please try again");
  }
});

// ── GET/POST /api/voice/doctor-schedule ──────────────────────────────────────
// Returns a doctor's configured working hours.
// Identify the doctor by doctor_id OR doctor_name (same two-pass matching as availability).

const doctorScheduleQuery = z.object({
  medical_center_id: z.unknown(),
  doctor_id: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().optional()),
  doctor_name: z.preprocess(emptyToUndefined, z.string().trim().max(200).optional()),
  lang: z.preprocess(emptyToUndefined, z.string().max(10).optional()),
});

async function handleDoctorSchedule(req: any, res: any): Promise<void> {
  const auth = getAuth(res);
  if (!auth) return;
  const src = req.method === "POST" ? req.body : req.query;
  const parsed = doctorScheduleQuery.safeParse(src);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "medical_center_id and either doctor_id or doctor_name are required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }
  if (!parsed.data.doctor_id && !parsed.data.doctor_name) {
    fail(res, 400, "MISSING_DOCTOR", "Provide doctor_id or doctor_name");
    return;
  }

  const lang = parsed.data.lang?.trim() || "en";

  const doctorFilters: any[] = [
    eq(doctorsTable.isAvailable, true),
    or(isNull(doctorsTable.medicalCenterId), eq(doctorsTable.medicalCenterId, auth.medicalCenterId))!,
  ];
  if (parsed.data.doctor_id) doctorFilters.push(eq(doctorsTable.id, parsed.data.doctor_id));

  const baseFilters = [...doctorFilters];
  let latinSearchParts: string[] = [];

  if (parsed.data.doctor_name) {
    const rawName = parsed.data.doctor_name;
    if (containsArabic(rawName)) {
      const nameParts = resolveArabicDoctorName(rawName);
      if (nameParts.length === 0) {
        fail(res, 404, "DOCTOR_NOT_FOUND", "Doctor not found");
        return;
      }
      const nameConds = [
        ...nameParts.flatMap(v => [
          ilike(doctorsTable.firstName, `%${v}%`),
          ilike(doctorsTable.lastName, `%${v}%`),
        ]),
        ilike(doctorsTable.firstNameAr, `%${rawName}%`),
        ilike(doctorsTable.lastNameAr, `%${rawName}%`),
      ];
      doctorFilters.push(or(...nameConds)!);
    } else {
      const parts = rawName.trim().split(/[\s-]+/)
        .map(p => p.toLowerCase())
        .filter(p => p.length >= 2 && !LATIN_NAME_PARTICLES.has(p));
      if (parts.length === 0) {
        fail(res, 404, "DOCTOR_NOT_FOUND", "Doctor not found");
        return;
      }
      latinSearchParts = parts;
      for (const p of parts) {
        doctorFilters.push(or(
          ilike(doctorsTable.firstName, `%${p}%`),
          ilike(doctorsTable.lastName, `%${p}%`),
        )!);
      }
    }
  }

  let doctors = await getDb().select({
    id: doctorsTable.id,
    firstName: doctorsTable.firstName,
    lastName: doctorsTable.lastName,
    firstNameAr: doctorsTable.firstNameAr,
    lastNameAr: doctorsTable.lastNameAr,
    specialization: doctorsTable.specialization,
    practiceType: doctorsTable.practiceType,
  }).from(doctorsTable).where(and(...doctorFilters)).limit(50);

  if (doctors.length === 0 && latinSearchParts.length > 0) {
    const all = await getDb().select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
      firstNameAr: doctorsTable.firstNameAr,
      lastNameAr: doctorsTable.lastNameAr,
      specialization: doctorsTable.specialization,
      practiceType: doctorsTable.practiceType,
    }).from(doctorsTable).where(and(...baseFilters)).limit(200);
    doctors = all.filter(d => fuzzyNameMatch(d.firstName, d.lastName, latinSearchParts));
  }

  if (doctors.length === 0) {
    fail(res, 404, "DOCTOR_NOT_FOUND", "Doctor not found");
    return;
  }

  if (doctors.length > 1) {
    const matches = doctors.map(d => ({
      doctor_id: d.id,
      name: doctorNameRaw(d.firstName, d.lastName, d.firstNameAr, d.lastNameAr, lang),
    }));
    ok(res, {
      ambiguous: true,
      matches,
      message: lang.startsWith("ar")
        ? "وجدنا أكثر من دكتور بهذا الاسم. حدّد رقم الدكتور."
        : "Multiple doctors found. Please specify the doctor_id.",
    });
    return;
  }

  const doctor = doctors[0];
  const schedules = await getDb()
    .select({
      dayOfWeek: doctorSchedulesTable.dayOfWeek,
      startTime: doctorSchedulesTable.startTime,
      endTime: doctorSchedulesTable.endTime,
    })
    .from(doctorSchedulesTable)
    .where(eq(doctorSchedulesTable.doctorId, doctor.id))
    .orderBy(asc(doctorSchedulesTable.dayOfWeek));

  const docRaw = doctorNameRaw(doctor.firstName, doctor.lastName, doctor.firstNameAr, doctor.lastNameAr, lang);

  ok(res, {
    doctor: {
      id: doctor.id,
      name: docRaw,
      specialization: localizeSpecialization(doctor.specialization, lang),
      practice_type: localizePracticeType(doctor.practiceType, lang),
    },
    schedule: schedules.map(s => ({
      day_of_week: dbDayToIso(s.dayOfWeek),
      day_name: localizedDayName(s.dayOfWeek, lang),
      start_time: s.startTime.slice(0, 5),
      end_time: s.endTime.slice(0, 5),
    })),
    message: buildScheduleMessage(
      docRaw,
      schedules.map(s => ({ dbDay: s.dayOfWeek, startTime: s.startTime, endTime: s.endTime })),
      lang,
    ),
  });
}
router.get("/doctor-schedule", handleDoctorSchedule);
router.post("/doctor-schedule", handleDoctorSchedule);

// ── GET/POST /api/voice/list-doctors ─────────────────────────────────────────
// Returns available doctors (not slots) in the requested language.
// Use this for "who are your doctors?" / "list specialists" intents.

const listDoctorsQuery = z.object({
  medical_center_id: z.unknown(),
  lang: z.preprocess(emptyToUndefined, z.string().max(10).optional()),
  specialization: z.preprocess(emptyToUndefined, z.string().max(100).optional()),
  practice_type: z.preprocess(
    v => (v === "" || v === null) ? undefined : (typeof v === "string" ? v.toLowerCase() : v),
    z.enum(["specialist", "consultative"]).optional(),
  ),
});

async function handleListDoctors(req: any, res: any): Promise<void> {
  const auth = getAuth(res);
  if (!auth) return;
  const src = req.method === "POST" ? req.body : req.query;
  const parsed = listDoctorsQuery.safeParse(src);
  if (!parsed.success) {
    fail(res, 400, "INVALID_REQUEST", "medical_center_id is required");
    return;
  }
  if (!parseCenterId(parsed.data.medical_center_id, auth.medicalCenterId)) {
    fail(res, 403, "TENANT_MISMATCH", "medical_center_id does not match this credential");
    return;
  }

  const lang = parsed.data.lang?.trim() || "en";

  const filters: any[] = [
    eq(doctorsTable.isAvailable, true),
    or(isNull(doctorsTable.medicalCenterId), eq(doctorsTable.medicalCenterId, auth.medicalCenterId))!,
  ];

  if (parsed.data.practice_type) {
    filters.push(eq(doctorsTable.practiceType, parsed.data.practice_type));
  }

  if (parsed.data.specialization) {
    const requested = parsed.data.specialization;
    if (isGeneralPracticeRequest(requested)) {
      const gpCats = await getDb().select({ id: doctorCategoriesTable.id }).from(doctorCategoriesTable)
        .where(or(ilike(doctorCategoriesTable.name, "%general%"), ilike(doctorCategoriesTable.name, "%family%")));
      const gpIds = gpCats.map(c => c.id);
      const catMatch = gpIds.length > 1
        ? inArray(doctorsTable.categoryId, gpIds)
        : gpIds.length === 1 ? eq(doctorsTable.categoryId, gpIds[0]) : undefined;
      filters.push(specializationCondition(requested, catMatch));
    } else {
      filters.push(specializationCondition(requested));
    }
  }

  const doctors = await getDb().select({
    id: doctorsTable.id,
    firstName: doctorsTable.firstName,
    lastName: doctorsTable.lastName,
    firstNameAr: doctorsTable.firstNameAr,
    lastNameAr: doctorsTable.lastNameAr,
    specialization: doctorsTable.specialization,
    practiceType: doctorsTable.practiceType,
  }).from(doctorsTable).where(and(...filters)).orderBy(doctorsTable.firstName).limit(50);

  ok(res, {
    doctors: doctors.map(d => ({
      doctor_id: d.id,
      doctor_name: doctorFullName(d.firstName, d.lastName, d.firstNameAr, d.lastNameAr, lang),
      specialization: localizeSpecialization(d.specialization, lang),
      practice_type: localizePracticeType(d.practiceType, lang),
    })),
    total: doctors.length,
  });
}
router.get("/list-doctors", handleListDoctors);
router.post("/list-doctors", handleListDoctors);

export default router;
