import { ilike, or, sql, type SQL } from "drizzle-orm";
import { doctorsTable } from "@workspace/db";

/**
 * Specialization matching helpers.
 *
 * Patients (and WhatsApp flows) usually ask for "General Practice" or "GP",
 * while clinics record the same doctor as "General Practitioner",
 * "General Medicine" or "Family Medicine". Treat those as one specialty.
 */

const GP_PATTERN = /general\s*(practice|practitioner|medicine)|\bfamily\s*medicine\b|\bgp\b/i;

const GP_ALIASES = new Set([
  "gp",
  "general practice",
  "general_practice",
  "general practitioner",
  "general medicine",
  "family medicine",
]);

export function isGeneralPractice(specialization: string | null | undefined): boolean {
  return !!specialization && GP_PATTERN.test(specialization);
}

export function isGeneralPracticeRequest(requested: string): boolean {
  return GP_ALIASES.has(requested.trim().toLowerCase());
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** SQL predicate equivalent to `specializationMatches`, applied in the database. */
export function specializationCondition(requested: string, categoryMatch?: SQL): SQL {
  const wanted = requested.trim().toLowerCase();
  const textMatch = GP_ALIASES.has(wanted)
    ? or(
        ilike(doctorsTable.specialization, "%general practice%"),
        ilike(doctorsTable.specialization, "%general practitioner%"),
        ilike(doctorsTable.specialization, "%general medicine%"),
        ilike(doctorsTable.specialization, "%family medicine%"),
        sql`${doctorsTable.specialization} ~* ${"\\mgp\\M"}`,
      )!
    : sql`${doctorsTable.specialization} ILIKE ${"%" + escapeLike(wanted) + "%"} ESCAPE '\\'`;
  return categoryMatch ? or(textMatch, categoryMatch)! : textMatch;
}

/** True when `specialization` should be returned for a `requested` specialty. */
export function specializationMatches(
  specialization: string | null | undefined,
  requested: string,
): boolean {
  const wanted = requested.trim().toLowerCase();
  if (GP_ALIASES.has(wanted)) return isGeneralPractice(specialization);
  return (specialization ?? "").toLowerCase().includes(wanted);
}
