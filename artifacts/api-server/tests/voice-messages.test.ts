import assert from "node:assert/strict";
import test from "node:test";
import {
  stripDoctorTitle,
  doctorNameRaw,
  doctorNameWithTitle,
  dbDayToIso,
  localizedDayName,
  shortDateTime,
  buildCancelPreviewMessage,
  buildCancelConfirmedMessage,
  buildReschedulePreviewMessage,
  buildRescheduleConfirmedMessage,
  buildScheduleMessage,
  buildNoUpcomingAppointmentMessage,
  buildSlotTakenMessage,
  buildAlreadyCancelledMessage,
} from "../src/lib/voice-messages.ts";

const TZ = "Asia/Dubai";
const DATE = new Date("2025-06-15T08:00:00Z"); // Sunday 12:00 GST

test("stripDoctorTitle removes English prefix", () => {
  assert.equal(stripDoctorTitle("Dr. Sarah"), "Sarah");
  assert.equal(stripDoctorTitle("Dr Sarah"), "Sarah");
  assert.equal(stripDoctorTitle("Fadi"), "Fadi");
});

test("stripDoctorTitle removes Arabic prefix", () => {
  assert.equal(stripDoctorTitle("د. فادي"), "فادي");
  assert.equal(stripDoctorTitle("دكتور سارة"), "سارة");
  assert.equal(stripDoctorTitle("الدكتور فادي"), "فادي");
  assert.equal(stripDoctorTitle("الدكتورة ريم"), "ريم");
});

test("doctorNameRaw returns English name", () => {
  assert.equal(doctorNameRaw("Dr. Fadi", "Al Sioufi", null, null, "en"), "Fadi Al Sioufi");
});

test("doctorNameRaw returns Arabic name when lang=ar", () => {
  const name = doctorNameRaw("Fadi", "Al Sioufi", "الدكتور فادي", "السيوفي", "ar");
  assert.equal(name, "فادي السيوفي");
});

test("doctorNameRaw falls back to English when no Arabic fields and lang=ar", () => {
  const name = doctorNameRaw("Fadi", "Al Sioufi", null, null, "ar");
  assert.equal(name, "Fadi Al Sioufi");
});

test("doctorNameWithTitle adds correct prefix per language", () => {
  assert.equal(doctorNameWithTitle("Sarah", "en"), "Dr. Sarah");
  assert.equal(doctorNameWithTitle("سارة", "ar"), "الدكتور سارة");
  assert.equal(doctorNameWithTitle("Sarah", "ur"), "ڈاکٹر Sarah");
});

test("dbDayToIso converts Sunday 0 → 7, rest unchanged", () => {
  assert.equal(dbDayToIso(0), 7);
  assert.equal(dbDayToIso(1), 1);
  assert.equal(dbDayToIso(6), 6);
});

test("localizedDayName returns correct day names", () => {
  assert.equal(localizedDayName(0, "en"), "Sunday");
  assert.equal(localizedDayName(0, "ar"), "الأحد");
  assert.equal(localizedDayName(1, "ar"), "الاثنين");
  assert.equal(localizedDayName(5, "ur"), "جمعہ");
});

test("buildCancelPreviewMessage includes doctor title and YES/نعم", () => {
  const msgEn = buildCancelPreviewMessage("Sarah", DATE, TZ, "en");
  assert.ok(msgEn.includes("Dr. Sarah"), `expected Dr. Sarah in: ${msgEn}`);
  assert.ok(msgEn.includes("YES"), `expected YES in: ${msgEn}`);

  const msgAr = buildCancelPreviewMessage("سارة", DATE, TZ, "ar");
  assert.ok(msgAr.includes("الدكتور سارة"), `expected الدكتور سارة in: ${msgAr}`);
  assert.ok(msgAr.includes("نعم"), `expected نعم in: ${msgAr}`);
});

test("buildCancelConfirmedMessage confirms cancellation", () => {
  const msgEn = buildCancelConfirmedMessage("Sarah", DATE, TZ, "en");
  assert.ok(msgEn.includes("Dr. Sarah"));
  assert.ok(msgEn.toLowerCase().includes("cancel"));

  const msgAr = buildCancelConfirmedMessage("سارة", DATE, TZ, "ar");
  assert.ok(msgAr.includes("إلغاء") || msgAr.includes("الغاء") || msgAr.includes("إلغ"), `expected cancellation word in: ${msgAr}`);
});

test("buildReschedulePreviewMessage same doctor omits new doctor name in Arabic", () => {
  const newDate = new Date("2025-06-22T08:00:00Z");
  const msgSame = buildReschedulePreviewMessage("فادي", DATE, "فادي", newDate, TZ, "ar");
  // Same doctor: should NOT repeat the doctor name as "new doctor"
  const occurrences = (msgSame.match(/فادي/g) ?? []).length;
  assert.ok(occurrences === 1, `expected 1 occurrence of فادي in same-doctor message, got ${occurrences}: ${msgSame}`);
});

test("buildReschedulePreviewMessage different doctor shows both names in English", () => {
  const newDate = new Date("2025-06-22T08:00:00Z");
  const msg = buildReschedulePreviewMessage("Sarah", DATE, "John", newDate, TZ, "en");
  assert.ok(msg.includes("Dr. Sarah"), `expected Dr. Sarah in: ${msg}`);
  assert.ok(msg.includes("Dr. John"), `expected Dr. John in: ${msg}`);
  assert.ok(msg.includes("YES"), `expected YES in: ${msg}`);
});

test("buildRescheduleConfirmedMessage confirms with doctor and time", () => {
  const msgEn = buildRescheduleConfirmedMessage("John", DATE, TZ, "en");
  assert.ok(msgEn.includes("Dr. John"));
  assert.ok(msgEn.toLowerCase().includes("reschedul") || msgEn.toLowerCase().includes("done"));
});

test("buildScheduleMessage with empty schedule returns contact-clinic message", () => {
  const msgEn = buildScheduleMessage("Sarah", [], "en");
  assert.ok(msgEn.includes("No schedule"), `expected No schedule in: ${msgEn}`);

  const msgAr = buildScheduleMessage("سارة", [], "ar");
  assert.ok(msgAr.includes("ما عنده") || msgAr.includes("عيادة"), `expected clinic contact in: ${msgAr}`);
});

test("buildScheduleMessage with entries lists days", () => {
  const schedule = [
    { dbDay: 0, startTime: "09:00", endTime: "17:00" },
    { dbDay: 1, startTime: "08:00", endTime: "14:00" },
  ];
  const msgEn = buildScheduleMessage("Sarah", schedule, "en");
  assert.ok(msgEn.includes("Sunday"), `expected Sunday in: ${msgEn}`);
  assert.ok(msgEn.includes("Monday"), `expected Monday in: ${msgEn}`);
  assert.ok(msgEn.includes("09:00"), `expected 09:00 in: ${msgEn}`);
});

test("buildNoUpcomingAppointmentMessage returns language-appropriate message", () => {
  const msgEn = buildNoUpcomingAppointmentMessage("en");
  assert.ok(msgEn.toLowerCase().includes("no upcoming") || msgEn.toLowerCase().includes("appointment"), `en: ${msgEn}`);

  const msgAr = buildNoUpcomingAppointmentMessage("ar");
  assert.ok(msgAr.includes("مواعيد") || msgAr.includes("موعد"), `ar: ${msgAr}`);
});

test("buildSlotTakenMessage returns language-appropriate message", () => {
  const msgEn = buildSlotTakenMessage("en");
  assert.ok(msgEn.toLowerCase().includes("slot") || msgEn.toLowerCase().includes("taken"), `en: ${msgEn}`);

  const msgAr = buildSlotTakenMessage("ar");
  assert.ok(msgAr.includes("موعد") || msgAr.includes("حُجز") || msgAr.includes("حجز"), `ar: ${msgAr}`);
});

test("buildAlreadyCancelledMessage includes doctor name and past-cancelled phrasing", () => {
  const msgEn = buildAlreadyCancelledMessage("Sarah", DATE, TZ, "en");
  assert.ok(msgEn.includes("Dr. Sarah"));
  assert.ok(msgEn.toLowerCase().includes("already cancel") || msgEn.toLowerCase().includes("cancelled"), `en: ${msgEn}`);

  const msgAr = buildAlreadyCancelledMessage("سارة", DATE, TZ, "ar");
  assert.ok(msgAr.includes("الدكتور سارة"), `ar: ${msgAr}`);
  assert.ok(msgAr.includes("ملغى") || msgAr.includes("ملغ"), `ar cancellation word: ${msgAr}`);
});
