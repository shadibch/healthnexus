export const PRACTICE_TYPES = ["specialist", "consultative"] as const;
export type PracticeType = (typeof PRACTICE_TYPES)[number];

export function isPracticeType(value: string): value is PracticeType {
  return value === "specialist" || value === "consultative";
}

function firstQueryValue(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function isAffirmative(value: unknown): boolean {
  const raw = firstQueryValue(value);
  if (raw === true) return true;
  if (typeof raw !== "string") return false;
  return ["1", "true", "yes"].includes(raw.trim().toLowerCase());
}

/**
 * Optional doctor-list flags. `specialist` and `consultative` cannot both be set.
 * Absent or false leaves the result unfiltered by practice type.
 */
export function parsePracticeFlags(query: { specialist?: unknown; consultative?: unknown }):
  { ok: true; practiceType?: PracticeType } | { ok: false; error: string } {
  const specialist = isAffirmative(query.specialist);
  const consultative = isAffirmative(query.consultative);
  if (specialist && consultative) {
    return { ok: false, error: "Provide only one of specialist or consultative" };
  }
  if (specialist) return { ok: true, practiceType: "specialist" };
  if (consultative) return { ok: true, practiceType: "consultative" };
  return { ok: true };
}
