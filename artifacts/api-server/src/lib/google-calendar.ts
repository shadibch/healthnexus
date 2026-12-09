import { createSign } from "node:crypto";
import { logger } from "./logger";

/**
 * Lightweight Google Calendar API wrapper using a service account.
 *
 * Required environment variable:
 *   GOOGLE_SERVICE_ACCOUNT_KEY  — full JSON of the downloaded service account key file
 *
 * Setup per doctor:
 *   1. Create a Google Calendar for the doctor (can be done inside any Google account).
 *   2. Share it with the service account email (from the JSON key) with
 *      "Make changes to events" permission.
 *   3. Copy the calendar ID (Settings → Integrate calendar → Calendar ID).
 *   4. Store it in doctors.google_calendar_id for that doctor.
 */

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

interface TokenCache {
  token: string;
  expiresAt: number;
}

let tokenCache: TokenCache | null = null;

function signJwt(payload: Record<string, unknown>, privateKey: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${header}.${body}`;
  const sign = createSign("RSA-SHA256");
  sign.update(signingInput);
  const signature = sign.sign(privateKey, "base64url");
  return `${signingInput}.${signature}`;
}

async function getAccessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);

  if (tokenCache && tokenCache.expiresAt > now + 60) {
    return tokenCache.token;
  }

  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error("GOOGLE_SERVICE_ACCOUNT_KEY is not configured");

  const sa: ServiceAccount = JSON.parse(raw);
  const jwt = signJwt(
    {
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/calendar",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    },
    sa.private_key,
  );

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Google token exchange failed ${res.status}: ${body}`);
  }
  const data = await res.json() as { access_token: string; expires_in: number };
  tokenCache = { token: data.access_token, expiresAt: now + data.expires_in };
  return data.access_token;
}

export interface CalendarEventInput {
  calendarId: string;
  summary: string;
  description?: string;
  startIso: string;
  endIso: string;
  timeZone: string;
  attendeeEmail?: string | null;
}

/** Creates a Google Calendar event. Returns the new eventId, or null on failure. */
export async function createCalendarEvent(input: CalendarEventInput): Promise<string | null> {
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_KEY) return null;
  try {
    const token = await getAccessToken();
    const body: Record<string, unknown> = {
      summary: input.summary,
      description: input.description,
      start: { dateTime: input.startIso, timeZone: input.timeZone },
      end: { dateTime: input.endIso, timeZone: input.timeZone },
    };
    if (input.attendeeEmail) {
      body.attendees = [{ email: input.attendeeEmail }];
    }
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(input.calendarId)}/events`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      logger.warn({ status: res.status, body: err }, "Google Calendar create event failed");
      return null;
    }
    const data = await res.json() as { id: string };
    return data.id;
  } catch (err) {
    logger.warn({ err }, "Google Calendar create event error");
    return null;
  }
}

/** Updates an existing Google Calendar event (e.g. after reschedule). */
export async function updateCalendarEvent(
  calendarId: string,
  eventId: string,
  patch: Partial<Omit<CalendarEventInput, "calendarId">>,
): Promise<boolean> {
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_KEY) return false;
  try {
    const token = await getAccessToken();
    const body: Record<string, unknown> = {};
    if (patch.summary) body.summary = patch.summary;
    if (patch.description) body.description = patch.description;
    if (patch.startIso && patch.timeZone) body.start = { dateTime: patch.startIso, timeZone: patch.timeZone };
    if (patch.endIso && patch.timeZone) body.end = { dateTime: patch.endIso, timeZone: patch.timeZone };
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      logger.warn({ status: res.status, body: err }, "Google Calendar update event failed");
      return false;
    }
    return true;
  } catch (err) {
    logger.warn({ err }, "Google Calendar update event error");
    return false;
  }
}

/** Deletes a Google Calendar event (e.g. on cancellation). */
export async function deleteCalendarEvent(calendarId: string, eventId: string): Promise<boolean> {
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_KEY) return false;
  try {
    const token = await getAccessToken();
    const res = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok && res.status !== 410) {
      logger.warn({ status: res.status }, "Google Calendar delete event failed");
      return false;
    }
    return true;
  } catch (err) {
    logger.warn({ err }, "Google Calendar delete event error");
    return false;
  }
}
