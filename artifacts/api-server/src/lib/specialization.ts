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

/** True when `specialization` should be returned for a `requested` specialty. */
export function specializationMatches(
  specialization: string | null | undefined,
  requested: string,
): boolean {
  const wanted = requested.trim().toLowerCase();
  if (GP_ALIASES.has(wanted)) return isGeneralPractice(specialization);
  return (specialization ?? "").toLowerCase().includes(wanted);
}
