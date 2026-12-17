import "server-only";

import type { Check, SupportTeam } from "@/data/types";
import type { Store } from "../store";
import { buildChatTeam, type ChatExtras, type ChatFilter } from "./adapt";
import { createFreshchatClient, type ReportEvent } from "./api";

type FreshchatClient = ReturnType<typeof createFreshchatClient>;

/**
 * Conversations (Freshchat) → the "YamaMi support" card in section 07 and the
 * YamaMi check in section 09. Settings come from environment variables:
 *
 * - FRESHCHAT_API_URL, FRESHCHAT_API_KEY (required): Admin → Configure → API Tokens.
 * - FRESHCHAT_CHANNELS / FRESHCHAT_GROUPS (optional): comma-separated parts of
 *   the channel / group names that belong to YamaMi (default channels: "yamami";
 *   set FRESHCHAT_CHANNELS to an empty value for every chat).
 * - FRESHCHAT_LABEL (optional): card title, default "YamaMi support".
 * - FRESHCHAT_FIRST_REPLY_MINUTES (optional): first-reply target, default 60.
 * - FRESHCHAT_REFRESH_MINUTES (optional): how often to pull new reports, default 15.
 */
export interface FreshchatConfig {
  baseUrl: string;
  apiKey: string;
  label: string;
  filter: ChatFilter;
  targetMs: number;
  refreshMs: number;
  /** Tests only: report polling interval. */
  pollMs?: number;
}

const list = (v?: string) => (v ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const num = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

export function freshchatConfigFromEnv(env: Record<string, string | undefined> = process.env): FreshchatConfig | null {
  const raw = env.FRESHCHAT_API_URL?.trim();
  const apiKey = env.FRESHCHAT_API_KEY?.trim();
  if (!raw || !apiKey) return null;
  // Accept "x.freshchat.com", "https://x.freshchat.com", ".../v2" or ".../v2/".
  const baseUrl = (raw.startsWith("http") ? raw : `https://${raw}`).replace(/\/+$/, "").replace(/\/v2$/, "");
  return {
    baseUrl,
    apiKey,
    label: env.FRESHCHAT_LABEL?.trim() || "YamaMi support",
    // The account also holds CDS chats; YamaMi's channels all have "YamaMi" in their name.
    filter: { channels: env.FRESHCHAT_CHANNELS === undefined ? ["yamami"] : list(env.FRESHCHAT_CHANNELS), groups: list(env.FRESHCHAT_GROUPS) },
    targetMs: num(env.FRESHCHAT_FIRST_REPLY_MINUTES, 60) * 60_000,
    refreshMs: num(env.FRESHCHAT_REFRESH_MINUTES, 15) * 60_000,
    pollMs: env.FRESHCHAT_POLL_MS ? num(env.FRESHCHAT_POLL_MS, 2000) : undefined,
  };
}

export interface FreshchatBrief {
  team: SupportTeam;
  check: Check;
  fetchedAt: number;
  /** The "YamaMi chat" section's lists and charts (absent in snapshots saved before it existed). */
  extras?: ChatExtras;
  /** Row counts and column names per report (no values) — for /api/health. */
  reports?: Record<string, { rows: number; columns: string[] }>;
}

const SNAPSHOT_KEY = "freshchat:snapshot:v2";
const DAY = 86_400_000;

const JOB_KEY = "freshchat:job";
/**
 * A report job older than this is dropped and started again. Long on purpose:
 * the page only refreshes when someone opens it, so a job may not be checked
 * again for hours (e.g. overnight) — dropping it sooner meant it never finished.
 */
const JOB_MAX_AGE = 6 * 3_600_000;
/** The last snapshot is shown (with its time in Sources) while a refresh runs or fails. */
const SNAPSHOT_MAX_AGE = 7 * 86_400_000;
const REQUIRED = ["Conversation-Created", "First-Response-Time", "Conversation-Resolved"] as const;
const EVENTS: ReportEvent[] = [...REQUIRED, "Conversation-Agent-Assigned"];

/** The reports are still being prepared by Freshchat (first run, no snapshot yet). */
export class FreshchatPending extends Error {}

type Rows = Record<string, string>[];
interface Job {
  key: string;
  startedAt: number;
  ids: Partial<Record<ReportEvent, string>>;
}

async function compute(cfg: FreshchatConfig, fc: FreshchatClient, rows: Record<ReportEvent, Rows>, now: number): Promise<FreshchatBrief> {
  const agents = await fc.agents().catch(() => []);
  const agentNames = new Map(agents.map((a) => [a.id, [a.first_name, a.last_name].filter(Boolean).join(" ") || a.email || a.id]));
  const { team, check, extras } = buildChatTeam({
    label: cfg.label,
    checkSource: "Freshchat · YamaMi",
    created: rows["Conversation-Created"],
    firstResponses: rows["First-Response-Time"],
    resolved: rows["Conversation-Resolved"],
    assigned: rows["Conversation-Agent-Assigned"],
    agentNames,
    filter: cfg.filter,
    targetMs: cfg.targetMs,
    now,
  });
  const reports = Object.fromEntries(Object.entries(rows).map(([ev, r]) => [ev, { rows: r?.length ?? 0, columns: Object.keys(r?.[0] ?? {}) }]));
  return { team, check, extras, fetchedAt: now, reports };
}

/** Without a store (local dev): start the reports and wait for them. */
async function fetchBlocking(cfg: FreshchatConfig, fc: FreshchatClient, now: number): Promise<FreshchatBrief> {
  const start = new Date(now - 30 * DAY);
  const end = new Date(now);
  const rows = {} as Record<ReportEvent, Rows>;
  for (const ev of EVENTS) {
    rows[ev] = await fc.report(ev, start, end).catch((e) => {
      if (ev === "Conversation-Agent-Assigned") return []; // optional: owners then come from who replied first
      throw e;
    });
  }
  return compute(cfg, fc, rows, now);
}

/**
 * The YamaMi chat card. Freshchat prepares reports asynchronously, so this
 * never waits for them: it starts a report job (kept in the store), checks it
 * once per page refresh, and keeps showing the last snapshot meanwhile. A new
 * job starts when the snapshot is older than `refreshMs`. Snapshots under
 * 7 days old are shown (with their time) while a refresh is pending or failing.
 */
export async function loadFreshchat(cfg: FreshchatConfig, store: Store | null, now: number, opts: { readOnly?: boolean } = {}): Promise<FreshchatBrief> {
  const fc = createFreshchatClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, pollMs: cfg.pollMs });
  const key = `${cfg.baseUrl}|${cfg.label}|${cfg.filter.channels}|${cfg.filter.groups}|${cfg.targetMs}`;
  if (opts.readOnly) {
    // Page builds: show the last snapshot (so a deploy doesn't blank the section), never start reports.
    const snap = store ? await store.get<FreshchatBrief & { key: string }>(SNAPSHOT_KEY).catch(() => null) : null;
    if (snap && snap.key === key && now - snap.fetchedAt < SNAPSHOT_MAX_AGE) return snap;
    throw new FreshchatPending("no snapshot yet");
  }
  if (!store) return fetchBlocking(cfg, fc, now);

  const snap = await store.get<FreshchatBrief & { key: string }>(SNAPSHOT_KEY).catch(() => null);
  const usable = snap && snap.key === key ? snap : null;
  if (usable && now - usable.fetchedAt < cfg.refreshMs) return usable;
  const fallback = (err: unknown) => {
    if (usable && now - usable.fetchedAt < SNAPSHOT_MAX_AGE) return usable;
    throw err;
  };

  try {
    let job = await store.get<Job>(JOB_KEY).catch(() => null);
    if (!job || job.key !== key || now - job.startedAt > JOB_MAX_AGE) {
      const start = new Date(now - 30 * DAY);
      const end = new Date(now);
      const ids: Job["ids"] = {};
      for (const ev of EVENTS) {
        try {
          ids[ev] = await fc.startReport(ev, start, end);
        } catch (e) {
          if (ev !== "Conversation-Agent-Assigned") throw e;
        }
      }
      job = { key, startedAt: now, ids };
      await store.set(JOB_KEY, job);
    }
    const rows = {} as Record<ReportEvent, Rows | null>;
    await Promise.all(
      EVENTS.map(async (ev) => {
        const id = job!.ids[ev];
        rows[ev] = id ? await fc.reportRows(id).catch((e) => (ev === "Conversation-Agent-Assigned" ? [] : Promise.reject(e))) : [];
      }),
    );
    // Assignments are optional: don't hold the card back for them for long.
    if (rows["Conversation-Agent-Assigned"] === null && now - job.startedAt > 5 * 60_000) rows["Conversation-Agent-Assigned"] = [];
    if (EVENTS.some((ev) => rows[ev] === null)) {
      return fallback(new FreshchatPending("Freshchat is still preparing the chat reports"));
    }
    const fresh = await compute(cfg, fc, rows as Record<ReportEvent, Rows>, job.startedAt);
    await store.set(SNAPSHOT_KEY, { ...fresh, key });
    await store.del(JOB_KEY);
    return fresh;
  } catch (err) {
    if (err instanceof FreshchatPending) throw err;
    await store.del(JOB_KEY).catch(() => {}); // start over next time
    return fallback(err);
  }
}
