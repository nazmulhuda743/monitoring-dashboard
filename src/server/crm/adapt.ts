/**
 * Pure mapping: CRM records (+ Freshdesk ticket counts per company) → the
 * "Key clients" section (04): renewals in the next 60 days with value, health,
 * a one-line signal and a suggested move. No I/O, easy to test.
 */
import type { Client, ClientHealth } from "@/data/types";
import { BUSINESS_TZ } from "@/lib/business-time";
import type { CrmRecord } from "./api";

const DAY = 86_400_000;
export const RUNWAY_DAYS = 60;

/** Open / overdue Freshdesk tickets for one company (by lower-cased name). */
export interface TicketCounts {
  open: number;
  overdue: number;
}

export interface ClientMapInput {
  records: CrmRecord[];
  /** Deal → account name / industry (deals mode). */
  accounts: Map<number, CrmRecord>;
  industries: Map<number, string>;
  renewalField: string;
  valueField: string;
  tickets: Record<string, TicketCounts>;
  now: number;
  timeZone?: string;
}

/** A record's field: top level first, then custom_field (Freshsales keeps cf_* there). */
export function field(r: CrmRecord, name: string): unknown {
  if (r[name] != null && r[name] !== "") return r[name];
  return r.custom_field?.[name] ?? r.custom_field?.[name.replace(/^cf_/, "")] ?? null;
}

/** "2026-12-21" / ISO → ms at local midnight-ish (date-only values read as UTC noon to avoid day slips). */
export function parseDate(v: unknown): number {
  if (typeof v !== "string" || !v.trim()) return NaN;
  const s = v.trim();
  return /^\d{4}-\d\d-\d\d$/.test(s) ? Date.parse(`${s}T12:00:00Z`) : Date.parse(s);
}

export const normName = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\b(b\.?v\.?|n\.?v\.?|inc|ltd|llc|s\.?a\.?|corp|co)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function money(v: number): { value: string; valueK: number } {
  if (!Number.isFinite(v) || v <= 0) return { value: "–", valueK: 0 };
  const k = v / 1000;
  return v >= 1_000_000
    ? { value: `$${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`, valueK: Math.round(k) }
    : { value: `$${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`, valueK: Math.round(k) };
}

export function mapClients(input: ClientMapInput): Client[] {
  const { records, accounts, industries, renewalField, valueField, tickets, now, timeZone = BUSINESS_TZ } = input;
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" });
  const rows = records
    .map((r) => {
      const at = parseDate(field(r, renewalField));
      const daysOut = Math.ceil((at - now) / DAY);
      const acct = typeof r.sales_account_id === "number" ? accounts.get(r.sales_account_id) : undefined;
      const name = String(acct?.name ?? r.name ?? "Unnamed");
      const indId = (acct?.industry_type_id ?? r.industry_type_id) as number | undefined;
      const sector = (indId != null && industries.get(indId)) || "Client";
      const amount = Number(field(r, valueField) ?? NaN);
      const lastContact = parseDate(field(acct ?? r, "last_contacted") ?? field(r, "last_contacted"));
      return { r, at, daysOut, name, sector, amount, lastContact };
    })
    .filter((x) => Number.isFinite(x.at) && x.daysOut >= 0 && x.daysOut <= RUNWAY_DAYS)
    .sort((a, b) => a.at - b.at);

  return rows.map((x, i) => {
    const t = tickets[normName(x.name)] ?? { open: 0, overdue: 0 };
    const quietDays = Number.isFinite(x.lastContact) ? Math.floor((now - x.lastContact) / DAY) : null;
    const h: ClientHealth =
      (t.overdue > 0 && x.daysOut <= 30) || t.overdue >= 3 ? "risk" : t.overdue > 0 || t.open >= 3 || (quietDays != null && quietDays > 30) ? "watch" : "ok";
    const parts: string[] = [];
    if (t.overdue) parts.push(`${t.overdue} overdue ${t.overdue === 1 ? "ticket" : "tickets"} in Freshdesk${t.open > t.overdue ? `, ${t.open} open` : ""}.`);
    else if (t.open) parts.push(`${t.open} open ${t.open === 1 ? "ticket" : "tickets"} in Freshdesk, none overdue.`);
    else parts.push("No open tickets in Freshdesk.");
    if (quietDays != null) parts.push(quietDays === 0 ? "In touch today." : `Last contact ${quietDays} ${quietDays === 1 ? "day" : "days"} ago.`);
    const move =
      h === "risk"
        ? "Call them before the renewal, and get the overdue tickets closed first."
        : h === "watch"
          ? quietDays != null && quietDays > 30 && !t.overdue
            ? "Nobody has talked to them in a month. Book a short check-in."
            : "Check in this week so support issues don’t reach the renewal."
          : x.daysOut <= 14
            ? "Confirm the renewal this week."
            : "Nothing needed from you yet.";
    const anchor: Client["runway"]["anchor"] = x.daysOut < 8 ? "l" : x.daysOut > 50 ? "r" : "c";
    return {
      name: x.name,
      sector: x.sector,
      ...money(x.amount),
      date: fmt.format(x.at),
      daysOut: x.daysOut,
      h,
      signal: parts.join(" "),
      move,
      runway: { top: i % 2 === 0, anchor },
    };
  });
}

/** Axis labels under the renewal runway: today, +15, +30, +45, +60 days. */
export function runwayAxisFor(now: number, timeZone = BUSINESS_TZ) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" });
  return [0, 15, 30, 45, 60].map((d, i) => ({
    t: i === 0 ? "Today" : fmt.format(now + d * DAY),
    left: i * 25,
    tx: i === 0 ? "none" : i === 4 ? "translateX(-100%)" : "translateX(-50%)",
  }));
}
