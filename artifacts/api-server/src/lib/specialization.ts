import { ilike, or, sql, type SQL } from "drizzle-orm";
import { doctorsTable } from "@workspace/db";

/**
 * Specialization matching helpers.
 *
 * Patients (and WhatsApp/Make flows) often send short or variant names:
 *   "Orthopedics"  → stored as "Orthopedic Surgeon"
 *   "ENT"          → stored as "Otolaryngologist (ENT)"
 *   "GP" / "General Practice" → stored as "General Practitioner" / "Family Medicine"
 * The alias tables below normalise these at the DB level.
 */

// ── General Practice ──────────────────────────────────────────────────────────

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

// ── Specialization alias map ──────────────────────────────────────────────────
// Each key is a user-facing term (lowercase). Values are ILIKE patterns OR'd
// together against the specialization column.

const SPEC_ALIAS_PATTERNS: Record<string, string[]> = {
  // Orthopedics — strip trailing "s" so "Orthopedics" matches "Orthopedic Surgeon"
  "orthopedics": ["%orthopedic%"],
  "ortho": ["%orthopedic%"],
  "orthopedic surgery": ["%orthopedic%"],

  // ENT — use the parenthesised abbreviation to avoid matching "Gastroenterologist"
  "ent": ["%(ent)%", "%otolaryngol%"],
  "ear nose throat": ["%otolaryngol%", "%(ent)%"],
  "otolaryngology": ["%otolaryngol%"],

  // OB/GYN
  "ob/gyn": ["%ob/gyn%", "%gynecol%", "%obstetri%"],
  "obgyn": ["%ob/gyn%", "%gynecol%", "%obstetri%"],
  "gynecology": ["%gynecol%", "%ob/gyn%"],
  "obstetrics": ["%obstetri%", "%ob/gyn%"],

  // -ology → -ologist / -ologist normalisations
  "cardiology": ["%cardio%"],
  "neurology": ["%neurol%"],
  "dermatology": ["%dermatol%"],
  "gastroenterology": ["%gastroenterol%"],
  "urology": ["%urol%"],
  "nephrology": ["%nephrol%"],
  "pulmonology": ["%pulmonol%"],
  "rheumatology": ["%rheumatol%"],
  "oncology": ["%oncol%"],
  "hematology": ["%hematol%"],
  "endocrinology": ["%endocrinol%"],
  "ophthalmology": ["%ophthal%"],
  "psychiatry": ["%psychiatr%"],
  "pediatrics": ["%pediatr%"],
  "geriatrics": ["%geriatr%"],

  // Surgery variants
  "neurosurgery": ["%neurosurg%"],
  "plastic surgery": ["%plastic%"],
  "vascular surgery": ["%vascular%"],
  "cardiothoracic surgery": ["%cardiothorac%"],
  "cardiovascular surgery": ["%cardiovascular%", "%cardiothorac%"],

  // Allergy / Immunology
  "allergy": ["%allerg%"],
  "immunology": ["%immunol%"],
  "allergology": ["%allerg%"],

  // Misc
  "infectious disease": ["%infectious%"],
  "pain management": ["%pain%"],
  "rehabilitation": ["%rehabilit%"],
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** SQL predicate equivalent to `specializationMatches`, applied in the database. */
export function specializationCondition(requested: string, categoryMatch?: SQL): SQL {
  const wanted = requested.trim().toLowerCase();

  let textMatch: SQL;
  if (GP_ALIASES.has(wanted)) {
    textMatch = or(
      ilike(doctorsTable.specialization, "%general practice%"),
      ilike(doctorsTable.specialization, "%general practitioner%"),
      ilike(doctorsTable.specialization, "%general medicine%"),
      ilike(doctorsTable.specialization, "%family medicine%"),
      sql`${doctorsTable.specialization} ~* ${"\\mgp\\M"}`,
    )!;
  } else if (wanted === "ent" || wanted === "ear nose throat") {
    // Word-boundary regex catches "ENT", "ENT Specialist", "ENT Doctor", etc.
    // without accidentally matching "Gastroenterologist" (where "ent" sits inside a word).
    // %(ent)% and %otolaryngol% keep covering the formal medical spellings.
    textMatch = or(
      ilike(doctorsTable.specialization, "%(ent)%"),
      ilike(doctorsTable.specialization, "%otolaryngol%"),
      sql`${doctorsTable.specialization} ~* ${"\\mENT\\M"}`,
    )!;
  } else if (SPEC_ALIAS_PATTERNS[wanted]) {
    const clauses = SPEC_ALIAS_PATTERNS[wanted].map(p => ilike(doctorsTable.specialization, p));
    textMatch = clauses.length === 1 ? clauses[0] : or(...clauses)!;
  } else {
    textMatch = sql`${doctorsTable.specialization} ILIKE ${"%" + escapeLike(wanted) + "%"} ESCAPE '\\'`;
  }

  return categoryMatch ? or(textMatch, categoryMatch)! : textMatch;
}

/** True when `specialization` should be returned for a `requested` specialty. */
export function specializationMatches(
  specialization: string | null | undefined,
  requested: string,
): boolean {
  const spec = (specialization ?? "").toLowerCase();
  const wanted = requested.trim().toLowerCase();
  if (GP_ALIASES.has(wanted)) return isGeneralPractice(specialization);
  if (wanted === "ent" || wanted === "ear nose throat") {
    return /\bent\b/i.test(spec) || spec.includes("otolaryngol") || spec.includes("(ent)");
  }
  if (SPEC_ALIAS_PATTERNS[wanted]) {
    // Strip ILIKE wildcards and test as substrings
    return SPEC_ALIAS_PATTERNS[wanted].some(p => spec.includes(p.replace(/%/g, "").toLowerCase()));
  }
  return spec.includes(wanted);
}
