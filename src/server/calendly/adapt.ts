/**
 * Pure mapping from Calendly scheduled events to the dashboard's calendar:
 * today's meetings (card in 01 + the focus dial), meeting prep from what
 * invitees answered when booking, and the "This week" card in 09.
 * All times are Curaçao time.
 */
import type { CalendarEvent, Check } from "@/data/types";
import { businessDayBounds, businessWeekStart, toBusinessTime, weekdayName } from "@/lib/business-time";
import type { CalEvent, CalInvitee, CalLocation } from "./api";

const ms = (iso: string) => Date.parse(iso);
const hhmm = (t: number) => {
  const b = toBusinessTime(new Date(t));
  return `${String(b.hour).padStart(2, "0")}:${String(b.minute).padStart(2, "0")}`;
};
const hoursOf = (t: number) => toBusinessTime(new Date(t)).hours;
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function fmtDuration(mins: number) {
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const LOCATION: Record<string, string> = {
  google_conference: "Google Meet",
  zoom: "Zoom",
  zoom_conference: "Zoom",
  microsoft_teams_conference: "Teams",
  webex_conference: "Webex",
  gotomeeting: "GoTo",
  outbound_call: "Phone call",
  inbound_call: "Phone call",
  physical: "In person",
};
export function locationLabel(l?: CalLocation | null) {
  if (!l?.type) return null;
  if (LOCATION[l.type]) return LOCATION[l.type];
  if (l.type === "custom" || l.type === "ask_invitee") return l.location ? short(l.location, 24) : null;
  return null;
}

/** Event uuid (last part of its URI). */
export const eventId = (e: CalEvent) => e.uri.split("/").pop() ?? e.uri;

/** Today's meetings for the calendar card and the dial. */
export function mapSchedule(events: CalEvent[], invitees: Map<string, CalInvitee[]>, now: number): CalendarEvent[] {
  const { start, end } = businessDayBounds(now);
  return events
    .filter((e) => e.status !== "canceled" && ms(e.start_time) < end && ms(e.end_time) > start)
    .sort((a, b) => ms(a.start_time) - ms(b.start_time))
    .map((e) => {
      const s = Math.max(ms(e.start_time), start);
      const f = Math.min(ms(e.end_time), end);
      const people = invitees.get(eventId(e)) ?? [];
      const names = people.map((p) => p.name).filter(Boolean);
      const qa = people.flatMap((p) =>
        (p.questions_and_answers ?? [])
          .filter((x) => x.answer?.trim())
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
          .map((x) => ({ who: p.name, q: x.question, a: x.answer.trim() })),
      );
      const mins = Math.round((f - s) / 60_000);
      const count = e.invitees_counter?.active ?? people.length;
      const meta = [fmtDuration(mins), locationLabel(e.location), count > 1 ? `${count} invitees` : names[0]].filter(Boolean).join(" · ");
      const booked = people.map((p) => (p.created_at ? ms(p.created_at) : NaN)).filter(Number.isFinite);
      return {
        k: `cal-${eventId(e)}`,
        start: hoursOf(s),
        end: f === end ? 24 : hoursOf(f),
        t: hhmm(s),
        title: e.name,
        dialTitle: short(e.name, 18),
        meta,
        kind: "n",
        prep: {
          goal: qa[0] ? short(qa[0].a, 160) : "No notes from the invitee.",
          with: names.length ? names.join(", ") : "No invitee details",
          ctx: qa.slice(qa[0] ? 1 : 0, 4).map((x) => ({ src: "CALENDLY", t: short(`${x.q}: ${x.a}`, 160) })),
          last: booked.length ? `Booked ${shortDay(Math.min(...booked), now)} via Calendly.` : "Booked via Calendly.",
        },
      } satisfies CalendarEvent;
    });
}

function shortDay(t: number, now: number) {
  const d = Math.round((businessDayBounds(now).start - businessDayBounds(t).start) / 86_400_000);
  if (d <= 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  const b = toBusinessTime(new Date(t));
  return `on ${b.day}/${b.month}`;
}

export function calendarFooter(schedule: CalendarEvent[]) {
  if (!schedule.length) return "No Calendly meetings today. Only meetings booked through Calendly show here.";
  const last = schedule.reduce((m, e) => (e.end > m.end ? e : m));
  const endT = last.end >= 24 ? "midnight" : `${String(Math.floor(last.end)).padStart(2, "0")}:${String(Math.round((last.end % 1) * 60)).padStart(2, "0")}`;
  return `Last meeting ends ${endT}. Calendly bookings only.`;
}

/** "This week" card in 09: meetings and hours booked Mon–Sun, busiest day. */
export function mapWeekCheck(events: CalEvent[], now: number): Check {
  const weekStart = businessWeekStart(now);
  const inWeek = events.filter((e) => e.status !== "canceled" && ms(e.start_time) >= weekStart && ms(e.start_time) < weekStart + 7 * 86_400_000);
  const mins = inWeek.reduce((n, e) => n + Math.max(0, (ms(e.end_time) - ms(e.start_time)) / 60_000), 0);
  const perDay = new Map<number, number>();
  for (const e of inWeek) {
    const d = toBusinessTime(new Date(ms(e.start_time))).weekdayIdx;
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
  }
  const busiest = [...perDay.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  const hours = Math.round((mins / 60) * 10) / 10;
  const n = inWeek.length;
  return {
    source: "Calendar",
    title: "This week",
    verdict: n
      ? `${n} Calendly ${n === 1 ? "meeting" : "meetings"}, ${hours}h booked. ${busiest && busiest[1] > 1 ? `${weekdayName(busiest[0])} is the busiest.` : "Nothing stacked up."}`
      : "No Calendly meetings booked this week.",
    ok: true,
    metrics: [
      { v: String(n), k: "meetings" },
      { v: `${hours}h`, k: "booked" },
      { v: busiest ? weekdayName(busiest[0]).slice(0, 3) : "–", k: "busiest" },
    ],
  };
}
