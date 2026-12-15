const DAY_NAMES_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const DAY_NAMES_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_NAMES_UR = ["اتوار", "پیر", "منگل", "بدھ", "جمعرات", "جمعہ", "ہفتہ"];

export function dbDayToIso(dbDay: number): number {
  return dbDay === 0 ? 7 : dbDay;
}

export function localizedDayName(dbDay: number, lang: string): string {
  if (lang.startsWith("ar")) return DAY_NAMES_AR[dbDay] ?? String(dbDay);
  if (lang.startsWith("ur")) return DAY_NAMES_UR[dbDay] ?? String(dbDay);
  return DAY_NAMES_EN[dbDay] ?? String(dbDay);
}

export function stripDoctorTitle(name: string): string {
  return name.replace(/^(dr\.?\s*|د\.\s*|دكتور\s*|الدكتورة\s*|الدكتور\s*)/i, "").trim();
}

export function doctorNameRaw(
  firstName: string,
  lastName: string | null,
  firstNameAr?: string | null,
  lastNameAr?: string | null,
  lang?: string,
): string {
  if (lang?.startsWith("ar") && (firstNameAr || lastNameAr)) {
    return `${stripDoctorTitle(firstNameAr ?? firstName)} ${stripDoctorTitle(lastNameAr ?? lastName ?? "")}`.trim();
  }
  return `${stripDoctorTitle(firstName)} ${stripDoctorTitle(lastName ?? "")}`.trim();
}

export function doctorNameWithTitle(raw: string, lang: string): string {
  if (!raw) return raw;
  if (lang.startsWith("ar")) return `الدكتور ${raw}`;
  if (lang.startsWith("ur")) return `ڈاکٹر ${raw}`;
  return `Dr. ${raw}`;
}

export function shortDateTime(date: Date, timeZone: string, lang: string): string {
  try {
    const intlLocale = lang.startsWith("ar") ? "ar-SA" : lang.startsWith("ur") ? "ur-PK" : "en-GB";
    const weekday = new Intl.DateTimeFormat(intlLocale, { timeZone, weekday: "long" }).format(date);
    const time = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
    if (lang.startsWith("ar")) return `يوم ${weekday} الساعة ${time}`;
    if (lang.startsWith("ur")) return `${weekday} ${time} بجے`;
    return `${weekday} at ${time}`;
  } catch {
    return date.toISOString();
  }
}

export function buildCancelPreviewMessage(
  docRaw: string,
  scheduledAt: Date,
  timeZone: string,
  lang: string,
): string {
  const docWithTitle = doctorNameWithTitle(docRaw, lang);
  const when = shortDateTime(scheduledAt, timeZone, lang);
  if (lang.startsWith("ar"))
    return `أبشر، موعدك مع ${docWithTitle} ${when}. تبي نلغيه؟ ردّ بـ *نعم* للتأكيد أو *لا* للإبقاء عليه.`;
  if (lang.startsWith("ur"))
    return `آپ کا اپائنٹمنٹ ${docWithTitle} کے ساتھ ${when} کو ہے۔ منسوخ کرنے کے لیے *ہاں* بھیجیں۔`;
  return `Your appointment with ${docWithTitle} is on ${when}. Reply *YES* to cancel it or *NO* to keep it.`;
}

export function buildCancelConfirmedMessage(
  docRaw: string,
  scheduledAt: Date,
  timeZone: string,
  lang: string,
): string {
  const docWithTitle = doctorNameWithTitle(docRaw, lang);
  const when = shortDateTime(scheduledAt, timeZone, lang);
  if (lang.startsWith("ar"))
    return `تم إلغاء موعدك مع ${docWithTitle} ${when} بنجاح. إذا تبي تحجز موعد ثاني، قول "أبي أحجز".`;
  if (lang.startsWith("ur"))
    return `${docWithTitle} کے ساتھ ${when} کا آپ کا اپائنٹمنٹ منسوخ ہو گیا۔`;
  return `Your appointment with ${docWithTitle} on ${when} has been cancelled.`;
}

export function buildReschedulePreviewMessage(
  oldDocRaw: string,
  oldAt: Date,
  newDocRaw: string,
  newAt: Date,
  timeZone: string,
  lang: string,
): string {
  const oldDoc = doctorNameWithTitle(oldDocRaw, lang);
  const newDoc = doctorNameWithTitle(newDocRaw, lang);
  const oldWhen = shortDateTime(oldAt, timeZone, lang);
  const newWhen = shortDateTime(newAt, timeZone, lang);
  if (lang.startsWith("ar")) {
    if (oldDocRaw === newDocRaw)
      return `موعدك الحالي مع ${oldDoc} ${oldWhen}. الموعد الجديد ${newWhen}. تبي نغيّره؟ ردّ بـ *نعم* للتأكيد.`;
    return `موعدك الحالي مع ${oldDoc} ${oldWhen}. الموعد الجديد مع ${newDoc} ${newWhen}. تبي نغيّره؟ ردّ بـ *نعم* للتأكيد.`;
  }
  if (lang.startsWith("ur"))
    return `آپ کا موجودہ اپائنٹمنٹ ${oldDoc} کے ساتھ ${oldWhen} کو ہے۔ نئی تاریخ ${newDoc} کے ساتھ ${newWhen}۔ *ہاں* بھیجیں۔`;
  return `Your current appointment with ${oldDoc} is on ${oldWhen}. New slot: ${newDoc} on ${newWhen}. Reply *YES* to confirm.`;
}

export function buildRescheduleConfirmedMessage(
  newDocRaw: string,
  newAt: Date,
  timeZone: string,
  lang: string,
): string {
  const docWithTitle = doctorNameWithTitle(newDocRaw, lang);
  const when = shortDateTime(newAt, timeZone, lang);
  if (lang.startsWith("ar")) return `تم تغيير موعدك بنجاح. الموعد الجديد مع ${docWithTitle} ${when}.`;
  if (lang.startsWith("ur"))
    return `آپ کا اپائنٹمنٹ کامیابی سے تبدیل ہو گیا۔ نئی تاریخ: ${docWithTitle} کے ساتھ ${when}۔`;
  return `Done! Your appointment has been rescheduled to ${docWithTitle} on ${when}.`;
}

export function buildScheduleMessage(
  docRaw: string,
  schedule: Array<{ dbDay: number; startTime: string; endTime: string }>,
  lang: string,
): string {
  const docWithTitle = doctorNameWithTitle(docRaw, lang);
  if (schedule.length === 0) {
    if (lang.startsWith("ar")) return `${docWithTitle} ما عنده أوقات عمل محددة حالياً. تواصل مع العيادة.`;
    if (lang.startsWith("ur"))
      return `${docWithTitle} کے لیے کوئی شیڈول دستیاب نہیں۔ کلینک سے رابطہ کریں۔`;
    return `No schedule is set for ${docWithTitle}. Please contact the clinic.`;
  }
  const days = schedule.map((s) => {
    const day = localizedDayName(s.dbDay, lang);
    const st = s.startTime.slice(0, 5);
    const et = s.endTime.slice(0, 5);
    if (lang.startsWith("ar")) return `يوم ${day} من ${st} إلى ${et}`;
    return `${day}: ${st}–${et}`;
  });
  if (lang.startsWith("ar")) return `${docWithTitle} يشتغل:\n${days.join("\n")}\nتبي تحجز موعد؟`;
  if (lang.startsWith("ur"))
    return `${docWithTitle} کا شیڈول:\n${days.join("\n")}\nکیا آپ اپائنٹمنٹ بک کرنا چاہتے ہیں؟`;
  return `${docWithTitle} works on:\n${days.join("\n")}\nWould you like to book an appointment?`;
}

export function buildNoUpcomingAppointmentMessage(lang: string): string {
  if (lang.startsWith("ar")) return "ما عندك مواعيد قادمة معنا حالياً.";
  if (lang.startsWith("ur")) return "آپ کا کوئی آنے والا اپائنٹمنٹ نہیں ہے۔";
  return "You have no upcoming appointments with us.";
}

export function buildSlotTakenMessage(lang: string): string {
  if (lang.startsWith("ar")) return "عذراً، هذا الموعد حُجز الآن. اختر وقتاً آخر.";
  if (lang.startsWith("ur")) return "معذرت، یہ وقت ابھی بک ہو گیا۔ کوئی اور وقت منتخب کریں۔";
  return "Sorry, that slot was just taken. Please choose another time.";
}

export function buildAlreadyCancelledMessage(
  docRaw: string,
  scheduledAt: Date,
  timeZone: string,
  lang: string,
): string {
  const docWithTitle = doctorNameWithTitle(docRaw, lang);
  const when = shortDateTime(scheduledAt, timeZone, lang);
  if (lang.startsWith("ar")) return `موعدك مع ${docWithTitle} ${when} ملغى مسبقاً.`;
  if (lang.startsWith("ur"))
    return `${docWithTitle} کے ساتھ ${when} کا اپائنٹمنٹ پہلے ہی منسوخ ہو چکا ہے۔`;
  return `Your appointment with ${docWithTitle} on ${when} was already cancelled.`;
}
