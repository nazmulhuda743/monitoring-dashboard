import "server-only";

import type { Check, SupportTeam } from "@/data/types";
import type { Store } from "../store";
import { buildChatTeam, type ChatFilter } from "./adapt";
import { createFreshchatClient } from "./api";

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
}

const SNAPSHOT_KEY = "freshchat:snapshot";
const DAY = 86_400_000;

async function fetchBrief(cfg: FreshchatConfig, now: number): Promise<FreshchatBrief> {
  const fc = createFreshchatClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, pollMs: cfg.pollMs });
  const start = new Date(now - 30 * DAY);
  const end = new Date(now);
  // One report at a time: the reports API is rate-limited per minute.
  const created = await fc.report("Conversation-Created", start, end);
  const firstResponses = await fc.report("First-Response-Time", start, end);
  const resolved = await fc.report("Conversation-Resolved", start, end);
  const assigned = await fc.report("Conversation-Agent-Assigned", start, end).catch((e) => {
    console.warn("[freshchat] assignments unavailable:", e instanceof Error ? e.message : e);
    return []; // optional: owners then come from who replied first
  });
  const agents = await fc.agents().catch(() => []);
  const agentNames = new Map(agents.map((a) => [a.id, [a.first_name, a.last_name].filter(Boolean).join(" ") || a.email || a.id]));
  const { team, check } = buildChatTeam({
    label: cfg.label,
    checkSource: "Freshchat · YamaMi",
    created,
    firstResponses,
    resolved,
    assigned,
    agentNames,
    filter: cfg.filter,
    targetMs: cfg.targetMs,
    now,
  });
  return { team, check, fetchedAt: now };
}

/**
 * Pulls fresh reports at most every `refreshMs` (snapshot kept in the store,
 * shared by all serverless instances). If a refresh fails, the last snapshot
 * is used while it is under 2 hours old.
 */
export async function loadFreshchat(cfg: FreshchatConfig, store: Store | null, now: number): Promise<FreshchatBrief> {
  const snap = store ? await store.get<FreshchatBrief & { key: string }>(SNAPSHOT_KEY).catch(() => null) : null;
  const key = `${cfg.baseUrl}|${cfg.label}|${cfg.filter.channels}|${cfg.filter.groups}|${cfg.targetMs}`;
  const usable = snap && snap.key === key ? snap : null;
  if (usable && now - usable.fetchedAt < cfg.refreshMs) return usable;
  try {
    const fresh = await fetchBrief(cfg, now);
    if (store) await store.set(SNAPSHOT_KEY, { ...fresh, key }).catch(() => {});
    return fresh;
  } catch (err) {
    if (usable && now - usable.fetchedAt < 2 * 3_600_000) return usable;
    throw err;
  }
}
