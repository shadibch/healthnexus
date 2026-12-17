// Timing for the appointment reminder scheduler.
//
// Each run looks back over a window that is twice the run interval, so a
// reminder whose trigger time falls between two runs (or during a slow or
// skipped run) is still picked up. Duplicates are prevented by the
// "already sent" check in the reminder query, so the overlap is safe.

export const DEFAULT_REMINDER_INTERVAL_MINUTES = 15;
const MIN_INTERVAL = 1;
const MAX_INTERVAL = 60;

/** Minutes between reminder runs, from REMINDER_INTERVAL_MINUTES (1–60, default 15). */
export function reminderIntervalMinutes(raw: string | undefined = process.env.REMINDER_INTERVAL_MINUTES): number {
  const n = Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isFinite(n)) return DEFAULT_REMINDER_INTERVAL_MINUTES;
  return Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, n));
}

/** Look-back window, in minutes, used by each reminder run. */
export function reminderWindowMinutes(intervalMinutes: number): number {
  return Math.max(10, intervalMinutes * 2);
}
