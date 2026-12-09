import "server-only";

import { freshdeskConfigFromEnv } from "./index";

/**
 * Read-only "what does this Freshdesk account look like?" check behind
 * GET /api/setup/freshdesk. Counts only: totals by status (Freshdesk search,
 * whole account, not just 30 days), where recent tickets come from, how many
 * are unassigned, and subjects that repeat ≥5 times (automated mail such as
 * newsletters). Never ticket bodies, emails, names or keys.
 */

type Env = Record<string, string | undefined>;
const DAY = 86_400_000;
const SOURCE: Record<number, string> = {
  1: "email",
  2: "portal",
  3: "phone",
  7: "chat",
  9: "feedback widget",
  10: "outbound email",
};
const STATUS: Record<number, string> = { 2: "open", 3: "pending", 4: "resolved", 5: "closed" };

interface Row {
  id: number;
  subject: string;
  status: number;
  source: number;
  responder_id: number | null;
  group_id: number | null;
  created_at: string;
  updated_at: string;
  due_by: string | null;
}

const count = <T,>(xs: T[], key: (x: T) => string) => {
  const out: Record<string, number> = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
};

/** "Re: [#123] Weekly digest – 3 Dec" → "weekly digest" (numbers/dates/prefixes removed). */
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

export async function checkFreshdesk(env: Env = process.env, now = Date.now()) {
  const cfg = freshdeskConfigFromEnv(env);
  if (!cfg) return { configured: false };
  let rateLimited = 0;
  const auth = `Basic ${Buffer.from(`${cfg.apiKey}:X`).toString("base64")}`;
  const get = async <T,>(path: string): Promise<T> => {
    let res = await fetch(`${cfg.baseUrl}/api/v2${path}`, { headers: { Authorization: auth }, cache: "no-store" });
    if (res.status === 429) {
      // Rate limited: wait as long as Freshdesk asks (max 20 s), then try once more.
      const wait = Math.min(20, Number(res.headers.get("retry-after")) || 5);
      rateLimited = Math.max(rateLimited, wait);
      await new Promise((r) => setTimeout(r, wait * 1000));
      res = await fetch(`${cfg.baseUrl}/api/v2${path}`, { headers: { Authorization: auth }, cache: "no-store" });
    }
    if (!res.ok) throw new Error(`${path.split("?")[0]} → HTTP ${res.status}`);
    return (await res.json()) as T;
  };
  const safe = async <T,>(f: () => Promise<T>): Promise<T | { error: string }> => {
    try {
      return await f();
    } catch (e) {
      return { error: e instanceof Error ? e.message : "failed" };
    }
  };
  const total = (q: string) =>
    safe(async () => (await get<{ total: number }>(`/search/tickets?query=${encodeURIComponent(`"${q}"`)}`)).total);
  const date = (d: number) => new Date(d).toISOString().slice(0, 10);

  // Whole-account totals (Freshdesk search; 1 call each, one at a time).
  const open = await total("status:2");
  const pending = await total("status:3");
  const resolved = await total("status:4");
  const closed = await total("status:5");
  const openUnassigned = await total("status:2 AND agent_id:null");
  const created7 = await total(`created_at:>'${date(now - 7 * DAY)}'`);
  const created30 = await total(`created_at:>'${date(now - 30 * DAY)}'`);

  // Newest 100 tickets ever created (any status).
  const newest = await safe(() =>
    get<Row[]>(`/tickets?updated_since=2000-01-01T00:00:00Z&order_by=created_at&order_type=desc&per_page=100`),
  );
  // What the dashboard reads: updated in the last 30 days (up to 10 pages).
  const window: Row[] = [];
  let capped = false;
  let windowError: string | undefined;
  const since = new Date(now - 30 * DAY).toISOString().replace(/\.\d{3}Z$/, "Z");
  for (let page = 1; page <= 10; page++) {
    const batch = await safe(() => get<Row[]>(`/tickets?updated_since=${since}&per_page=100&page=${page}`));
    if (!Array.isArray(batch)) {
      windowError = batch.error;
      break;
    }
    window.push(...batch);
    if (batch.length < 100) break;
    if (page === 10) capped = true;
  }
  const groups = await safe(() => get<{ id: number; name: string }[]>("/groups?per_page=100"));
  const groupName = new Map(Array.isArray(groups) ? groups.map((g) => [g.id, g.name]) : []);

  const week = (iso: string) => `${Math.floor((now - Date.parse(iso)) / (7 * DAY))}w ago`;
  const summary = (rows: Row[]) => ({
    tickets: rows.length,
    byStatus: count(rows, (t) => STATUS[t.status] ?? `custom ${t.status}`),
    bySource: count(rows, (t) => SOURCE[t.source] ?? `source ${t.source}`),
    byGroup: count(rows, (t) => (t.group_id == null ? "(no group)" : (groupName.get(t.group_id) ?? `group ${t.group_id}`))),
    assigned: rows.filter((t) => t.responder_id != null).length,
    unassigned: rows.filter((t) => t.responder_id == null).length,
    createdBy: count(rows, (t) => week(t.created_at)),
    updatedBy: count(rows, (t) => week(t.updated_at)),
    // Subjects seen ≥5 times = automated mail; one-off subjects are never shown.
    repeatedSubjects: Object.entries(count(rows, (t) => subjectKey(t.subject)))
      .filter(([k, n]) => n >= 5 && k)
      .slice(0, 15)
      .map(([subject, n]) => ({ subject, n })),
  });

  return {
    configured: true,
    domain: cfg.domain,
    totals: { open, pending, resolved, closed, openUnassigned, createdLast7Days: created7, createdLast30Days: created30 },
    newest: Array.isArray(newest)
      ? {
          highestTicketId: newest[0]?.id ?? null,
          newestCreatedAt: newest[0]?.created_at ?? null,
          ...summary(newest),
        }
      : newest,
    rateLimitedSeconds: rateLimited,
    dashboardWindow: { updatedSince: since, capped, error: windowError, ...summary(window) },
    groups: Array.isArray(groups) ? groups.map((g) => g.name) : groups,
  };
}
