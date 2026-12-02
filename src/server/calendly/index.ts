import "server-only";

import type { CalendarEvent, Check } from "@/data/types";
import { businessDayBounds, businessWeekStart } from "@/lib/business-time";
import { calendarFooter, eventId, mapSchedule, mapWeekCheck } from "./adapt";
import { createCalendlyClient, type CalInvitee } from "./api";

/** Settings from environment variables (Vercel → Settings → Environment Variables). */
export interface CalendlyConfig {
  /** CALENDLY_API_TOKEN — Calendly → Integrations & apps → API & webhooks → Personal access tokens. */
  token: string;
  /** CALENDLY_API_URL — only for tests (fake Calendly); default https://api.calendly.com. */
  baseUrl: string;
}

export function calendlyConfigFromEnv(env: Record<string, string | undefined> = process.env): CalendlyConfig | null {
  const token = env.CALENDLY_API_TOKEN?.trim();
  if (!token) return null;
  return { token, baseUrl: env.CALENDLY_API_URL?.trim().replace(/\/$/, "") || "https://api.calendly.com" };
}

export interface CalendlyBrief {
  schedule: CalendarEvent[];
  footer: string;
  check: Check;
}

const DAY = 86_400_000;

export async function loadCalendly(cfg: CalendlyConfig, now: number): Promise<CalendlyBrief> {
  const cal = createCalendlyClient({ baseUrl: cfg.baseUrl, token: cfg.token });
  const me = await cal.me();
  // Monday 00:00 → the later of Sunday 24:00 and tomorrow (today is always covered).
  const from = businessWeekStart(now);
  const to = Math.max(from + 7 * DAY, businessDayBounds(now).end);
  const events = await cal.events(me.uri, new Date(from), new Date(to));

  // Invitees (names + booking answers) only for today's meetings: ≤ 12 calls.
  const { start, end } = businessDayBounds(now);
  const today = events.filter((e) => Date.parse(e.start_time) < end && Date.parse(e.end_time) > start).slice(0, 12);
  const invitees = new Map<string, CalInvitee[]>();
  await Promise.all(
    today.map(async (e) => {
      try {
        invitees.set(eventId(e), await cal.invitees(e.uri));
      } catch {
        /* prep is optional: the meeting still shows */
      }
    }),
  );

  const schedule = mapSchedule(events, invitees, now);
  return { schedule, footer: calendarFooter(schedule), check: mapWeekCheck(events, now) };
}
