/**
 * Pure functions: Freshchat raw-report rows → the "YamaMi support" card
 * (section 07) and the YamaMi check (section 09). No I/O, easy to test.
 *
 * Rows come from four raw reports (CSV columns per the Freshchat Reports API):
 * - Conversation-Created: conversation_id, created_at, reopened, channel_name, group_name, …
 * - First-Response-Time: conversation_id, created_at, value_in_seconds, agent_id, agent_name, …
 * - Conversation-Resolved: conversation_id, created_at, agent_id, agent_name, …
 * - Conversation-Agent-Assigned (optional): conversation_id, created_at, agent_id, …
 *
 * Definitions (last 7 days unless noted):
 * - "Open": a conversation whose last (re)open is after its last resolve
 *   (reports cover 30 days, so older still-open chats are not seen).
 * - "Within SLA": chats started in the window whose first reply came within
 *   the target (FRESHCHAT_FIRST_REPLY_MINUTES, default 60). Open chats with no
 *   reply past the target count as missed; others wait until decided.
 * - "Waiting": open chats with no first reply, past the target.
 */
import type { ChatData, ChatOpen, Check, SupportAgent, SupportTeam } from "@/data/types";
import { BUSINESS_TZ } from "@/lib/business-time";
import { fmtHM } from "../freshdesk/adapt";

type Row = Record<string, string>;
const DAY = 86_400_000;
const SLA_TARGET = 95;

/** "2026-12-01 14:05:00" (UTC), ISO, or epoch seconds/ms → ms. NaN if empty. */
export function parseTime(v: string | undefined): number {
  const s = (v ?? "").trim();
  if (!s) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return n < 1e11 ? n * 1000 : n;
  }
  const isoish = s.replace(" ", "T");
  const hasZone = /([zZ]|[+-]\d\d:?\d\d)$/.test(isoish);
  return Date.parse(hasZone ? isoish : `${isoish}Z`);
}

const pick = (r: Row, ...keys: string[]) => {
  for (const k of keys) if (r[k] != null && r[k] !== "") return r[k];
  return "";
};
const convId = (r: Row) => pick(r, "conversation_id", "interaction_raw_id", "interaction_id");
const when = (r: Row) => parseTime(pick(r, "created_at", "created_time", "time"));
const yes = (v: string) => /^(true|1|yes)$/i.test(v.trim());
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function dayKey(t: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
}

export interface ChatFilter {
  /** Lower-case parts of channel names to keep (empty = all). */
  channels: string[];
  /** Lower-case parts of group names to keep (empty = all). */
  groups: string[];
}

export function rowMatches(r: Row, f: ChatFilter): boolean {
  const ch = (r.channel_name ?? "").toLowerCase();
  const gr = (r.group_name ?? "").toLowerCase();
  if (f.channels.length && !f.channels.some((c) => ch.includes(c))) return false;
  if (f.groups.length && !f.groups.some((g) => gr.includes(g))) return false;
  return true;
}

export interface ChatBuildInput {
  label: string;
  /** Source shown on the check card, e.g. "Freshchat · YamaMi". */
  checkSource: string;
  created: Row[];
  firstResponses: Row[];
  resolved: Row[];
  assigned?: Row[];
  /** id → display name (from /agents, plus names found in the reports). */
  agentNames: Map<string, string>;
  filter: ChatFilter;
  targetMs: number;
  now: number;
  timeZone?: string;
}

interface Conv {
  id: string;
  firstAt: number;
  lastOpenAt: number;
  lastResolvedAt: number;
  resolvedBy?: string;
  frtMs?: number;
  frtAgent?: string;
  assignee?: string;
  assignedAt: number;
  channel?: string;
  url?: string;
}

/** What the "YamaMi chat" section adds on top of the team card. */
export type ChatExtras = Pick<ChatData, "summary" | "open" | "channels" | "daily" | "total30" | "target">;

/** 130 min → "2h10", 3 days → "3d", 20 min → "20 min". */
function agoLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} min`;
  if (min < 48 * 60) return fmtHM(ms);
  return `${Math.floor(min / 1440)}d`;
}

export function buildChatTeam(input: ChatBuildInput): { team: SupportTeam; check: Check; open: number; waiting: number; stale: number; extras: ChatExtras } {
  const { label, checkSource, filter, targetMs, now, timeZone = BUSINESS_TZ } = input;
  const names = new Map(input.agentNames);
  const convs = new Map<string, Conv>();
  const get = (id: string) => {
    let c = convs.get(id);
    if (!c) convs.set(id, (c = { id, firstAt: NaN, lastOpenAt: NaN, lastResolvedAt: NaN, assignedAt: NaN }));
    return c;
  };

  // Conversations are in scope when a Created row matches the filter.
  for (const r of input.created) {
    const id = convId(r);
    const t = when(r);
    if (!id || !Number.isFinite(t) || !rowMatches(r, filter)) continue;
    const c = get(id);
    if (!yes(r.reopened ?? "") && !(c.firstAt <= t)) c.firstAt = t;
    if (!(c.lastOpenAt >= t)) c.lastOpenAt = t;
    c.channel ||= (r.channel_name ?? "").trim() || undefined;
    const url = (r.conv_url ?? "").trim();
    if (/^https:\/\//.test(url)) c.url = url;
  }
  const inScope = (r: Row) => convs.has(convId(r));
  const noteName = (r: Row) => {
    const id = pick(r, "agent_id", "actor_id");
    const n = pick(r, "agent_name", "actor_name");
    if (id && n && !names.has(id)) names.set(id, n);
    return id || undefined;
  };

  for (const r of input.firstResponses) {
    if (!inScope(r)) continue;
    const c = get(convId(r));
    const v = Number(pick(r, "value_in_seconds", "total_first_response_time_in_seconds"));
    if (!Number.isFinite(v) || c.frtMs != null) continue;
    c.frtMs = v * 1000;
    c.frtAgent = noteName(r);
  }
  for (const r of input.resolved) {
    if (!inScope(r)) continue;
    const c = get(convId(r));
    const t = when(r);
    if (Number.isFinite(t) && !(c.lastResolvedAt >= t)) {
      c.lastResolvedAt = t;
      c.resolvedBy = noteName(r);
    }
  }
  for (const r of input.assigned ?? []) {
    if (!inScope(r)) continue;
    const c = get(convId(r));
    const t = when(r);
    const agent = noteName(r);
    if (agent && Number.isFinite(t) && !(c.assignedAt >= t)) {
      c.assignedAt = t;
      c.assignee = agent;
    }
  }

  const all = [...convs.values()].map((c) => ({ ...c, firstAt: Number.isFinite(c.firstAt) ? c.firstAt : c.lastOpenAt }));
  const isOpen = (c: Conv) => !(c.lastResolvedAt >= c.lastOpenAt);
  const weekAgo = now - 7 * DAY;
  // Chats (re)opened 7+ days ago and never closed are "stale": shown apart so
  // the daily numbers reflect this week's chats, not an old backlog.
  const openAll = all.filter(isOpen);
  const stale = openAll.filter((c) => c.lastOpenAt < weekAgo);
  const open = openAll.filter((c) => c.lastOpenAt >= weekAgo);
  const waiting = open.filter((c) => c.frtMs == null && now - c.lastOpenAt > targetMs);
  const started = all.filter((c) => c.firstAt >= weekAgo);
  const resolvedWeek = all.filter((c) => c.lastResolvedAt >= weekAgo);

  /** true met · false missed · null not decided yet. */
  const met = (c: Conv): boolean | null => {
    if (c.frtMs != null) return c.frtMs <= targetMs;
    if (isOpen(c) && now - c.firstAt > targetMs) return false;
    return null;
  };
  const slaOf = (xs: Conv[]) => {
    const d = xs.map(met).filter((v): v is boolean => v !== null);
    return d.length ? Math.round((d.filter(Boolean).length / d.length) * 100) : null;
  };
  const sla = slaOf(started);
  const firstReplies = started.map((c) => c.frtMs).filter((v): v is number => v != null);
  const solveTimes = resolvedWeek.map((c) => c.lastResolvedAt - c.firstAt).filter((d) => Number.isFinite(d) && d >= 0);

  const trend: (number | null)[] = [];
  const trendDays: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const day = now - i * DAY;
    const key = dayKey(day, timeZone);
    trend.push(slaOf(started.filter((c) => dayKey(c.firstAt, timeZone) === key)));
    trendDays.push(new Intl.DateTimeFormat("en-US", { timeZone, weekday: "narrow" }).format(day));
  }

  // Who handles a chat: the last assignee, else whoever replied first.
  const owner = (c: Conv) => c.assignee ?? c.frtAgent;
  const ids = new Set<string>();
  for (const c of [...open, ...started, ...resolvedWeek]) {
    const o = owner(c);
    if (o) ids.add(o);
    if (c.resolvedBy && c.lastResolvedAt >= weekAgo) ids.add(c.resolvedBy);
  }
  const agents: SupportAgent[] = [...ids].map((id) => {
    const mineOpen = open.filter((c) => owner(c) === id);
    const mineStarted = started.filter((c) => owner(c) === id);
    const myWaiting = waiting.filter((c) => owner(c) === id).length;
    const reply = mean(mineStarted.map((c) => c.frtMs).filter((v): v is number => v != null));
    const mySla = slaOf(mineStarted) ?? 100;
    const slipping = mySla < SLA_TARGET;
    return {
      name: names.get(id) ?? `Agent ${id.slice(0, 8)}`,
      sub: myWaiting ? `${myWaiting} waiting for a reply` : "Chat support",
      subTone: myWaiting ? "amber" : undefined,
      open: mineOpen.length,
      solved: resolvedWeek.filter((c) => c.resolvedBy === id).length,
      firstReply: fmtHM(reply),
      firstReplyLate: reply > targetMs,
      sla: mySla,
      status: slipping ? "slip" : "ok",
    };
  });
  agents.sort((a, b) => b.open + b.solved - (a.open + a.solved));

  const unOpen = open.filter((c) => !owner(c));
  if (unOpen.length) {
    const unStarted = started.filter((c) => !owner(c));
    const unSla = slaOf(unStarted) ?? 100;
    agents.push({
      name: "Unassigned",
      sub: `${unOpen.length} waiting for an owner`,
      subTone: "amber",
      open: unOpen.length,
      solved: 0,
      firstReply: "–",
      firstReplyLate: false,
      sla: unSla,
      status: unSla < SLA_TARGET ? "slip" : "ok",
      unassigned: true,
    });
  }

  const slippingCount = agents.filter((a) => a.status === "slip" && !a.unassigned).length;
  const slaLabel = sla == null ? "–" : `${sla}%`;
  const slaOk = sla == null || sla >= SLA_TARGET;
  const targetLabel = fmtHM(targetMs);
  const oldest = [...waiting].sort((a, b) => a.lastOpenAt - b.lastOpenAt).slice(0, 3);
  const note = waiting.length
    ? `${waiting.length} ${waiting.length === 1 ? "chat has" : "chats have"} no reply after ${targetLabel}. Longest wait: ${agoLabel(now - (oldest[0]?.lastOpenAt ?? now))}.`
    : started.length
      ? `${started.length} new ${started.length === 1 ? "chat" : "chats"} this week. Nobody is waiting for a first reply.`
      : "No new chats this week.";
  const staleNote = stale.length
    ? ` ${stale.length} older ${stale.length === 1 ? "chat (opened 7+ days ago) is" : "chats (opened 7+ days ago) are"} still open in Freshchat. Close ${stale.length === 1 ? "it" : "them"} there to clear the backlog.`
    : "";

  const team: SupportTeam = {
    label,
    headline: `${open.length} open · ${waiting.length} waiting`,
    status: slippingCount ? `${slippingCount} ${slippingCount === 1 ? "person" : "people"} slipping` : waiting.length ? "Chats waiting" : "On time",
    tone: slippingCount || !slaOk || waiting.length ? "amber" : "mint",
    metrics: [
      { k: "Within SLA", v: slaLabel, tone: slaOk ? "mint" : "amber" },
      { k: "Avg 1st reply", v: fmtHM(mean(firstReplies)) },
      { k: "Avg to solve", v: fmtHM(mean(solveTimes)) },
      { k: "Waiting", v: String(waiting.length), tone: waiting.length ? "amber" : undefined },
    ],
    trend,
    trendDays,
    agents,
    noteTag: "Live",
    note: note + staleNote,
    noteTone: stale.length ? "amber" : "blue",
  };

  const check: Check = {
    source: checkSource,
    title: label,
    verdict: `${slaLabel} of chats answered within ${targetLabel}. ${waiting.length ? `${waiting.length} waiting for a reply.` : "Nobody waiting."}${stale.length ? ` ${stale.length} older still open.` : ""}`,
    ok: slaOk && waiting.length === 0,
    metrics: [
      { v: String(open.length), k: "open" },
      { v: slaLabel, k: "in SLA" },
      { v: fmtHM(mean(firstReplies)), k: "1st reply" },
    ],
  };
  // ---- extras for the "YamaMi chat" section ----
  const openChats: (ChatOpen & { sortKey: number })[] = openAll.map((c) => {
    const noReply = c.frtMs == null;
    const older = c.lastOpenAt < weekAgo;
    // Old backlog is listed on its own, not as a customer waiting right now.
    const late = noReply && !older && now - c.lastOpenAt > targetMs;
    const o = owner(c);
    return {
      id: c.id,
      channel: c.channel ?? "Chat",
      opened: `${agoLabel(now - c.lastOpenAt)} ago`,
      noReply,
      late,
      older,
      owner: o ? names.get(o) : undefined,
      url: c.url,
      // Late (no reply) first, longest wait first; then other open chats; old backlog last.
      sortKey: (older ? 2e13 : 0) + (late ? 0 : noReply ? 1e13 : 1.5e13) + c.lastOpenAt,
    };
  });
  openChats.sort((a, b) => a.sortKey - b.sortKey);

  const byChannel = new Map<string, { name: string; chats: number; open: number }>();
  for (const c of all) {
    const name = c.channel ?? "Other";
    const g = byChannel.get(name) ?? { name, chats: 0, open: 0 };
    g.chats++;
    if (isOpen(c)) g.open++;
    byChannel.set(name, g);
  }
  const daily: { label: string; date: string; n: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const day = now - i * DAY;
    const key = dayKey(day, timeZone);
    daily.push({
      label: new Intl.DateTimeFormat("en-US", { timeZone, weekday: "narrow" }).format(day),
      date: new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" }).format(day),
      n: all.filter((c) => dayKey(c.firstAt, timeZone) === key).length,
    });
  }

  const longest = oldest[0] ? agoLabel(now - oldest[0].lastOpenAt) : "";
  const lead = waiting.length ? "Customers are waiting." : stale.length ? "Answered, with a backlog." : open.length ? "Being handled." : "All caught up.";
  const tone = waiting.length ? "red" : stale.length || !slaOk ? "amber" : "mint";
  const parts = [
    waiting.length ? `${waiting.length} ${waiting.length === 1 ? "chat has" : "chats have"} had no reply for over ${targetLabel} (longest ${longest}).` : "",
    `${all.length} ${all.length === 1 ? "chat" : "chats"} in the last 30 days, ${started.length} this week.`,
    sla != null ? `${sla}% of this week’s chats got a first reply within ${targetLabel}.` : "",
    stale.length ? `${stale.length} older ${stale.length === 1 ? "chat is" : "chats are"} still open in Freshchat.` : "",
  ].filter(Boolean);

  const extras: ChatExtras = {
    summary: { lead, text: parts.join(" "), tone },
    open: openChats.map(({ sortKey: _sortKey, ...c }) => c),
    channels: [...byChannel.values()].sort((a, b) => b.chats - a.chats),
    daily,
    total30: all.length,
    target: targetLabel,
  };
  return { team, check, open: open.length, waiting: waiting.length, stale: stale.length, extras };
}
