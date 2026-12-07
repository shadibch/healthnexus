/** Canonical doctor specialties. Staff creation must use one of these names. */
export const DOCTOR_SPECIALTIES = [
  "Family Medicine Physician",
  "Internal Medicine Physician (Internist)",
  "Pediatrician",
  "Geriatrician",
  "Allergist / Immunologist",
  "Cardiologist",
  "Dermatologist",
  "Endocrinologist",
  "Gastroenterologist",
  "Hematologist",
  "Infectious Disease Specialist",
  "Nephrologist",
  "Neurologist",
  "Obstetrician / Gynecologist (OB/GYN)",
  "Oncologist",
  "Ophthalmologist",
  "Otolaryngologist (ENT)",
  "Pulmonologist",
  "Rheumatologist",
  "Urologist",
  "General Surgeon",
  "Cardiothoracic / Cardiovascular Surgeon",
  "Neurosurgeon",
  "Orthopedic Surgeon",
  "Plastic / Reconstructive Surgeon",
  "Vascular Surgeon",
  "Psychiatrist",
  "Physical Medicine & Rehabilitation Physician (Physiatrist)",
  "Pain Management Specialist",
  "Sports Medicine Physician",
  "Anesthesiologist",
  "Critical Care / Intensivist",
  "Emergency Medicine Physician",
  "Medical Geneticist",
  "Pathologist",
  "Radiologist",
  "Occupational & Preventive Medicine Physician",
] as const;

export type DoctorSpecialty = (typeof DOCTOR_SPECIALTIES)[number];

const SPECIALTY_SET = new Set<string>(DOCTOR_SPECIALTIES);

export function isDoctorSpecialty(value: string): value is DoctorSpecialty {
  return SPECIALTY_SET.has(value);
}
