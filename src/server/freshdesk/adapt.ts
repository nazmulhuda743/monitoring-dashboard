/**
 * Pure functions that turn raw Freshdesk tickets + agents into the
 * dashboard's SupportTeam / Check shapes. No I/O here, so it is easy to test.
 *
 * Definitions (last 7 days unless noted):
 * - "Within SLA": tickets created in the window whose first reply met
 *   Freshdesk's first-response due time (fr_due_by). Tickets still waiting
 *   for a first reply but not yet due are left out until they are decided.
 * - "Avg 1st reply": created → first agent reply, tickets created in window.
 * - "Avg to solve": created → resolved, tickets resolved in window.
 * - "Open": any ticket not Resolved (4) or Closed (5).
 * - "Overdue": open tickets past their resolution due time (due_by).
 */
import type { Check, Need, SupportAgent, SupportTeam } from "@/data/types";
import type { ToneName } from "@/lib/tones";
import { BUSINESS_TZ } from "@/lib/business-time";
import type { FdAgent, FdTicket } from "./api";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const SLA_TARGET = 95;
/** An agent whose average first reply is slower than this is shown in amber. */
const LATE_FIRST_REPLY_MS = 2 * HOUR;

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
const isOpen = (t: FdTicket) => t.status !== 4 && t.status !== 5;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/** 72 min → "1h12". */
export function fmtHM(durationMs: number): string {
  if (!Number.isFinite(durationMs)) return "–";
  const totalMin = Math.round(durationMs / 60_000);
  return `${Math.floor(totalMin / 60)}h${String(totalMin % 60).padStart(2, "0")}`;
}

/** true = met, false = missed, null = not decided yet. */
function firstReplyMet(t: FdTicket, now: number): boolean | null {
  const due = ms(t.fr_due_by);
  const replied = ms(t.stats?.first_responded_at);
  if (!Number.isFinite(due)) return Number.isFinite(replied) ? true : null;
  if (Number.isFinite(replied)) return replied <= due;
  return now > due ? false : null;
}

function slaPct(tickets: FdTicket[], now: number): number | null {
  const decided = tickets.map((t) => firstReplyMet(t, now)).filter((v): v is boolean => v !== null);
  if (!decided.length) return null;
  return Math.round((decided.filter(Boolean).length / decided.length) * 100);
}

/** Local calendar-day key (YYYY-MM-DD) in the given IANA time zone. */
function dayKey(t: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
}

export interface SupportBuildInput {
  label: string;
  tickets: FdTicket[];
  agents: FdAgent[];
  now: number;
  /** Calendar days for the daily SLA bars (default Curaçao). */
  timeZone?: string;
  /** Automated mail already taken out of `tickets` (shown in the note). */
  automated?: AutomatedMail;
}

export interface SupportBuildResult {
  team: SupportTeam;
  check: Check;
  /** Team-wide first-reply SLA % (null when no tickets were decided). */
  slaPct: number | null;
}

export function buildSupportTeam({ label, tickets, agents, now, timeZone = BUSINESS_TZ, automated }: SupportBuildInput): SupportBuildResult {
  const weekAgo = now - 7 * DAY;
  const createdInWindow = tickets.filter((t) => ms(t.created_at) >= weekAgo);
  const resolvedInWindow = tickets.filter((t) => ms(t.stats?.resolved_at) >= weekAgo);
  const open = tickets.filter(isOpen);
  const overdue = open.filter((t) => ms(t.due_by) < now);

  const sla = slaPct(createdInWindow, now);
  const firstReplies = createdInWindow
    .map((t) => ms(t.stats?.first_responded_at) - ms(t.created_at))
    .filter((d) => Number.isFinite(d) && d >= 0);
  const solveTimes = resolvedInWindow
    .map((t) => ms(t.stats?.resolved_at) - ms(t.created_at))
    .filter((d) => Number.isFinite(d) && d >= 0);

  // Daily SLA for the last 7 local days, oldest first. null = no ticket's
  // first-reply deadline has been decided that day (shown as a grey stub).
  const trend: (number | null)[] = [];
  const trendDays: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const day = now - i * DAY;
    const key = dayKey(day, timeZone);
    const ofDay = createdInWindow.filter((t) => dayKey(ms(t.created_at), timeZone) === key);
    trend.push(slaPct(ofDay, now));
    trendDays.push(new Intl.DateTimeFormat("en-US", { timeZone, weekday: "narrow" }).format(day));
  }

  // Per-agent rows: every agent (so the whole team is visible), plus anyone
  // else with open tickets or activity this week.
  const names = new Map(agents.map((a) => [a.id, a]));
  const ids = new Set<number>(agents.map((a) => a.id));
  for (const t of [...open, ...createdInWindow, ...resolvedInWindow]) if (t.responder_id != null) ids.add(t.responder_id);

  const agentRows: SupportAgent[] = [...ids].map((id) => {
    const mine = (xs: FdTicket[]) => xs.filter((t) => t.responder_id === id);
    const myOpen = mine(open);
    const myOverdue = mine(overdue).length;
    const myCreated = mine(createdInWindow);
    const avgReply = mean(
      myCreated.map((t) => ms(t.stats?.first_responded_at) - ms(t.created_at)).filter((d) => Number.isFinite(d) && d >= 0),
    );
    const mySla = slaPct(myCreated, now) ?? 100;
    const slipping = mySla < SLA_TARGET;
    const agent = names.get(id);
    return {
      name: agent?.contact.name ?? `Agent ${id}`,
      sub: slipping && myOverdue ? `${myOverdue} overdue` : agent?.contact.job_title || "Support agent",
      subTone: slipping && myOverdue ? "amber" : undefined,
      open: myOpen.length,
      solved: mine(resolvedInWindow).length,
      firstReply: fmtHM(avgReply),
      firstReplyLate: avgReply > LATE_FIRST_REPLY_MS,
      sla: mySla,
      status: slipping ? "slip" : "ok",
    };
  });
  // Busiest first, like the design (lead / most loaded at the top).
  agentRows.sort((a, b) => b.open + b.solved - (a.open + a.solved));

  // Tickets nobody owns yet: one extra row at the bottom.
  const noOwner = (xs: FdTicket[]) => xs.filter((t) => t.responder_id == null);
  const unOpen = noOwner(open);
  const unCreated = noOwner(createdInWindow);
  if (unOpen.length || unCreated.length) {
    const unReply = mean(unCreated.map((t) => ms(t.stats?.first_responded_at) - ms(t.created_at)).filter((d) => Number.isFinite(d) && d >= 0));
    const unSla = slaPct(unCreated, now) ?? 100;
    agentRows.push({
      name: "Unassigned",
      sub: unOpen.length ? `${unOpen.length} waiting for an owner` : "No agent yet",
      subTone: unOpen.length ? "amber" : undefined,
      open: unOpen.length,
      solved: noOwner(resolvedInWindow).length,
      firstReply: fmtHM(unReply),
      firstReplyLate: unReply > LATE_FIRST_REPLY_MS,
      sla: unSla,
      status: unSla < SLA_TARGET ? "slip" : "ok",
      unassigned: true,
    });
  }

  const slippingCount = agentRows.filter((a) => a.status === "slip" && !a.unassigned).length;
  const slaLabel = sla == null ? "–" : `${sla}%`;
  const slaOk = sla == null || sla >= SLA_TARGET;

  const oldestOverdue = [...overdue].sort((a, b) => ms(a.due_by) - ms(b.due_by)).slice(0, 3);
  const flooded = isFlooded(automated);
  const unowned = unOpen.length;
  const overdueNote = overdue.length
    ? `Most overdue: ${oldestOverdue.map((t) => `#${t.id} ${t.subject}`).join(" · ")}.`
    : "No open ticket is past its due time.";
  const note =
    automated && automated.total
      ? `${fmtN(automated.total)} automated emails (${automated.top.map((g) => `${fmtN(g.n)}× “${g.subject}”`).join(", ")}) are left out of these numbers. ${overdueNote}`
      : overdueNote;

  const team: SupportTeam = {
    label,
    headline: `${open.length} open · ${overdue.length} overdue`,
    status: flooded
      ? "Flooded"
      : slippingCount
        ? `${slippingCount} ${slippingCount === 1 ? "person" : "people"} slipping`
        : unowned
          ? `${unowned} without an owner`
          : "On time",
    tone: flooded ? "red" : slippingCount || !slaOk || unowned ? "amber" : "mint",
    metrics: [
      { k: "Within SLA", v: slaLabel, tone: slaOk ? "mint" : "amber" },
      { k: "Avg 1st reply", v: fmtHM(mean(firstReplies)) },
      { k: "Avg to solve", v: fmtHM(mean(solveTimes)) },
      { k: "Overdue", v: String(overdue.length), tone: overdue.length ? "amber" : undefined },
    ],
    trend,
    trendDays,
    agents: agentRows,
    noteTag: flooded ? "Flood" : "Live",
    note,
    noteTone: flooded ? "red" : "blue",
  };

  const check: Check = {
    source: "Freshdesk · CDS",
    title: "CDS support",
    verdict: `${flooded && automated ? `Flooded: ${fmtN(automated.lastWeek)} automated emails this week. ` : ""}${slaLabel} answered on time. ${overdue.length ? `${overdue.length} overdue; details in Support team.` : "Nothing overdue."}`,
    ok: slaOk && !flooded,
    metrics: [
      { v: String(open.length), k: "open" },
      { v: slaLabel, k: "in SLA" },
      { v: fmtHM(mean(firstReplies)), k: "1st reply" },
    ],
  };

  return { team, check, slaPct: sla };
}

const slaOf = (tm: SupportTeam) => Number.parseInt(tm.metrics.find((m) => m.k === "Within SLA")?.v ?? "", 10);

/** The line above the team cards, from whatever teams are shown (live or sample). */
export function summarizeSupport(teams: SupportTeam[]): { lead: string; text: string; tone: ToneName } {
  const slas = teams.map(slaOf).filter(Number.isFinite);
  const avg = slas.length ? Math.round(slas.reduce((a, b) => a + b, 0) / slas.length) : NaN;
  const slipping = teams.reduce((n, tm) => n + tm.agents.filter((a) => a.status === "slip" && !a.unassigned).length, 0);
  const unowned = teams.reduce((n, tm) => n + tm.agents.filter((a) => a.unassigned).reduce((m, a) => m + a.open, 0), 0);
  const flooded = teams.some((tm) => tm.noteTag === "Flood");
  const min = slas.length ? Math.min(...slas) : 100;
  const lead = min < 90 ? "Falling behind." : min < SLA_TARGET || slipping || unowned ? "Mostly on time." : "On time.";
  const people = slipping === 0 ? "" : `${slipping} ${slipping === 1 ? "person is" : "people are"} behind.`;
  const owners = unowned ? `${unowned} open ${unowned === 1 ? "ticket has" : "tickets have"} no owner.` : "";
  const flood = flooded ? "Automated emails are flooding Freshdesk; they’re left out here." : "";
  const who = [people, owners, flood].filter(Boolean).join(" ") || "Nobody is behind.";
  return {
    tone: lead === "Falling behind." ? "red" : unowned || flooded ? "amber" : "mint",
    lead,
    text: Number.isFinite(avg) ? `${avg}% of ${teams.length > 1 ? "tickets across both teams" : `${teams[0].label} tickets`} were answered within SLA. ${who}` : who,
  };
}

// ---- Automated mail (not customers) ----

/** "Re: [#12] Weekly digest – 3 Dec 2026" → "weekly digest #": numbers, dates and prefixes removed. */
export function subjectKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/^((re|fw|fwd|aw)\s*:\s*)+/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/[0-9]+/g, "#")
    .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/g, "")
    .replace(/[^a-z#]+/g, " ")
    .replace(/#( #)+/g, "#")
    .trim();
}

/** Subjects that are always machine-sent (Zapier errors, bounces, auto-replies). */
const AUTOMATED_SUBJECTS = [
  /possible error on your .*zap/i,
  /held tasks are still waiting to be replayed/i,
  /reached your task limit/i,
  /\bzap\b.*\b(turned off|paused|stopped|error)/i,
  /^(automatic reply|auto[- ]?reply|out of office)/i,
  /undeliverable|delivery status notification|mail delivery (failed|subsystem)/i,
];
/**
 * The same subject this many times in 30 days = a machine, not a customer.
 * Kept high on purpose: web forms give customers identical subjects too.
 */
export const FLOOD_REPEAT = 100;

export interface AutomatedMail {
  /** Automated tickets among the ones read (30 days). */
  total: number;
  /** …of which created in the last 7 days. */
  lastWeek: number;
  /** Biggest senders first: an example subject and how often it came. */
  top: { subject: string; n: number }[];
}

/** Splits customer tickets from automated mail (machine-sent or flooding). */
export function splitAutomated(tickets: FdTicket[], now: number): { real: FdTicket[]; automated: AutomatedMail } {
  const repeats = new Map<string, number>();
  for (const t of tickets) repeats.set(subjectKey(t.subject), (repeats.get(subjectKey(t.subject)) ?? 0) + 1);
  const isAuto = (t: FdTicket) => AUTOMATED_SUBJECTS.some((re) => re.test(t.subject)) || (repeats.get(subjectKey(t.subject)) ?? 0) >= FLOOD_REPEAT;
  const real: FdTicket[] = [];
  const auto: FdTicket[] = [];
  for (const t of tickets) (isAuto(t) ? auto : real).push(t);
  const groups = new Map<string, { subject: string; n: number }>();
  for (const t of auto) {
    const g = groups.get(subjectKey(t.subject)) ?? { subject: t.subject.trim(), n: 0 };
    g.n++;
    groups.set(subjectKey(t.subject), g);
  }
  return {
    real,
    automated: {
      total: auto.length,
      lastWeek: auto.filter((t) => ms(t.created_at) >= now - 7 * DAY).length,
      top: [...groups.values()].sort((a, b) => b.n - a.n).slice(0, 3),
    },
  };
}

/** Worth Bionda's attention: a steady stream of automated tickets. */
export const FLOOD_PER_WEEK = 20;
export const isFlooded = (a: AutomatedMail | undefined) => !!a && a.lastWeek >= FLOOD_PER_WEEK;

const fmtN = (n: number) => n.toLocaleString("en-US");

/** The "Freshdesk is flooded" card for "What needs you today". */
export function mapFloodNeed(a: AutomatedMail, ticketsUrl: string): Need {
  const top = a.top[0];
  return {
    id: "fd-flood",
    short: "the Freshdesk flood",
    energyLabel: "Freshdesk flood",
    source: "Freshdesk · CDS",
    due: `${fmtN(a.lastWeek)} this week`,
    tone: "red",
    title: `Freshdesk is flooded with automated emails`,
    why: `${fmtN(a.total)} of the tickets from the last 30 days were sent by a machine, not a customer${
      top ? ` (${fmtN(top.n)}× “${top.subject}”)` : ""
    }. Real customer tickets are buried under them. Ask whoever runs the automation to switch it off, then close these tickets in bulk.`,
    cta: "Open Freshdesk",
    url: ticketsUrl,
    overdue: true,
    color: RED,
    energyColor: RED,
    decision: { what: "Stopped the automated emails flooding Freshdesk", told: "", src: "FRESHDESK" },
  };
}

// ---- "What needs you today": tickets that are going wrong ----

/** At most this many tickets go to "needs you"; the rest are in section 07. */
export const MAX_ESCALATIONS = 3;
const PRIORITY_URGENT = 4;
const RED = "#F26B5E";
const AMBER = "#F5B13D";

/** 90 min → "1h", 3 days → "3d". */
function ago(durationMs: number): string {
  const h = durationMs / HOUR;
  if (h < 1) return `${Math.max(1, Math.round(durationMs / 60_000))} min`;
  if (h < 48) return `${Math.floor(h)}h`;
  return `${Math.floor(h / 24)}d`;
}

type Escalation = { t: FdTicket; kind: "overdue" | "unanswered" | "urgent"; since: number };

/** Open tickets past their resolution or first-reply deadline, or marked urgent. */
export function pickEscalations(tickets: FdTicket[], now: number): Escalation[] {
  const out: Escalation[] = [];
  for (const t of tickets.filter(isOpen)) {
    const due = ms(t.due_by);
    const frDue = ms(t.fr_due_by);
    const replied = Number.isFinite(ms(t.stats?.first_responded_at));
    if (due < now || t.is_escalated) out.push({ t, kind: "overdue", since: Number.isFinite(due) ? due : ms(t.updated_at) });
    else if ((!replied && frDue < now) || (!replied && t.fr_escalated)) out.push({ t, kind: "unanswered", since: Number.isFinite(frDue) ? frDue : ms(t.created_at) });
    else if (t.priority === PRIORITY_URGENT) out.push({ t, kind: "urgent", since: ms(t.created_at) });
  }
  const rank = { overdue: 0, unanswered: 1, urgent: 2 };
  // Worst kind first, then the one that has been wrong the longest.
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || a.since - b.since).slice(0, MAX_ESCALATIONS);
}

export function mapEscalationNeeds(
  picked: Escalation[],
  { agents, companies, now, ticketUrl }: { agents: FdAgent[]; companies: Map<number, string>; now: number; ticketUrl: (id: number) => string },
): Need[] {
  const agentName = new Map(agents.map((a) => [a.id, a.contact.name]));
  return picked.map(({ t, kind, since }) => {
    const company = t.company_id != null ? companies.get(t.company_id) : undefined;
    const owner = t.responder_id != null ? agentName.get(t.responder_id) : undefined;
    const late = ago(now - since);
    const due = kind === "overdue" ? `SLA breached ${late} ago` : kind === "unanswered" ? `No reply · ${late} late` : "Urgent";
    const what = kind === "overdue" ? "is past its resolution deadline" : kind === "unanswered" ? "has no first reply yet" : "is marked urgent";
    const label = company ?? `Ticket #${t.id}`;
    return {
      id: `fd-${t.id}`,
      short: company ? `${company}` : `ticket #${t.id}`,
      energyLabel: label.length > 18 ? `${label.slice(0, 17)}…` : label,
      source: "Freshdesk · CDS",
      due,
      tone: kind === "urgent" ? "amber" : "red",
      title: company ? `${company}: ${t.subject}` : t.subject,
      why: `Ticket #${t.id} ${what}. Opened ${ago(now - ms(t.created_at))} ago, ${owner ? `assigned to ${owner}` : "not assigned to anyone"}.`,
      cta: "Open ticket",
      url: ticketUrl(t.id),
      overdue: kind !== "urgent",
      color: kind === "urgent" ? AMBER : RED,
      decision: { what: `Handled ticket #${t.id}${company ? ` (${company})` : ""}`, told: owner ? `Told: ${owner}` : "", src: "FRESHDESK" },
    };
  });
}
