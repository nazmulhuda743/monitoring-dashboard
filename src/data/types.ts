/**
 * Domain types for the morning brief. These are the contracts the future
 * Freshdesk / ClickUp / LinkedIn / Google Calendar adapters must produce.
 */
import type { ToneName } from "@/lib/tones";

export type SourceName = "Freshdesk" | "Freshchat" | "CRM" | "ClickUp" | "LinkedIn" | "Calendar";

export type NeedId = string;
export type NeedStatus = "done" | "later";

export interface Need {
  id: NeedId;
  /** Short name used in "Start with …" CTA. */
  short: string;
  /** Label used in the energy visual. */
  energyLabel: string;
  source: string;
  due: string;
  tone: ToneName;
  title: string;
  why: string;
  cta: string;
  /** Link the main button opens (e.g. the ClickUp task). */
  url?: string;
  /** Past due → counted as "overdue" in the summary card. */
  overdue: boolean;
  /** Bar color in the summary card. */
  color: string;
  /** Arrow/label color in the energy visual (defaults to `color`). */
  energyColor?: string;
  /**
   * What "Decided this week" shows when this is marked done.
   * `undefined` → a generic line; `null` → nothing.
   */
  decision?: Omit<Decision, "day"> | null;
}

export type MeetingKind = "n" | "focus" | "flag" | "lunch";

export interface MeetingPrep {
  goal: string;
  with: string;
  ctx: { src: string; t: string }[];
  last: string;
}

export interface CalendarEvent {
  /** Key into prep notes; empty string = not preppable. */
  k: string;
  start: number; // decimal hours, e.g. 8.5 = 08:30
  end: number;
  t: string;
  title: string;
  /** Short title used on the focus dial. */
  dialTitle: string;
  meta: string;
  kind: MeetingKind;
  prep?: MeetingPrep;
}

export type WaitState = "late" | "today" | "blocked" | "ok" | "done";

export interface WaitingItem {
  id: string;
  who: string;
  role: string;
  what: string;
  asked: string;
  due: string;
  s: WaitState;
  label: string;
  url?: string;
  /** Label in the energy visual while this is late and not nudged. */
  energyLabel?: string;
}

export type ProjectStatus = "risk" | "you" | "watch" | "ok";

export interface Project {
  id: string;
  s: ProjectStatus;
  name: string;
  line: string;
  pct: number;
  next: string;
  owner: string;
  updated: string;
  latest: string;
  items: string[];
  url?: string;
}

export interface ProjectGroup {
  /** Company / ClickUp space, e.g. "Caribglobal Data Services". */
  label: string;
  items: Project[];
}

export type ClientHealth = "risk" | "watch" | "ok";

export interface Client {
  name: string;
  sector: string;
  value: string;
  valueK: number;
  date: string;
  daysOut: number;
  h: ClientHealth;
  signal: string;
  move: string;
  /** Renewal runway label placement. */
  runway: { top: boolean; anchor: "c" | "l" | "r" };
}

export type Channel = "you" | "cds" | "ymi";
export type PostBase = "ready" | "approved" | "draft" | "gap";
export type PostStatus = PostBase | "changes";

export interface Post {
  id: string;
  m: 11 | 12;
  d: number;
  dow: string;
  time: string;
  ch: Channel;
  title: string;
  by: string;
  base: PostBase;
  note: string;
  body: string;
  /** Label in the energy visual if this post still needs a decision. */
  energyLabel?: string;
}

export interface SupportAgent {
  name: string;
  sub: string;
  subTone?: ToneName;
  open: number;
  solved: number;
  firstReply: string;
  firstReplyLate: boolean;
  sla: number;
  status: "ok" | "slip" | "ramp";
  /** The "no agent assigned" row (live data); not a person, never counted as slipping. */
  unassigned?: boolean;
}

export interface SupportTeam {
  label: string;
  headline: string;
  status: string;
  tone: ToneName;
  metrics: { k: string; v: string; tone?: ToneName }[];
  /** Daily % within SLA, oldest first; null = no ticket decided that day. */
  trend: (number | null)[];
  /** Day letters under the trend bars (oldest first). Defaults to the design's. */
  trendDays?: string[];
  agents: SupportAgent[];
  noteTag: string;
  note: string;
  noteTone: ToneName;
}

export interface Decision {
  day: string;
  what: string;
  told: string;
  src: string;
}

export interface Check {
  source: string;
  title: string;
  verdict: string;
  ok: boolean;
  metrics: { v: string; k: string }[];
  /** Set when the source isn't connected (or failed): shown instead of the verdict. */
  offline?: string;
}

/** One line of the business pulse strip. */
export interface PulseLine {
  co: string;
  v: string;
  tone: ToneName;
  text: string;
}

/**
 * Parts of the page that have no live source yet. The value is the message
 * shown in place of the data (e.g. "Connect Google Calendar to see …").
 */
export type OfflinePart = "calendar" | "waiting" | "projects" | "clients" | "content" | "linkedin" | "decisions" | "pulse";

export interface Pull {
  /** Color */
  c: string;
  /** Label */
  t: string;
}

export interface SourceInfo {
  name: SourceName;
  /** Last sync, Curaçao "HH:MM". */
  t: string;
  /**
   * live = real data · mock = sample data (demo mode) · off = not connected ·
   * error = failed (sample data in demo mode) · setup = configured but needs a
   * one-time action (e.g. "Connect LinkedIn"); see `action`.
   */
  state: "live" | "mock" | "off" | "error" | "setup";
  /** Shown instead of the time when there is something to do. */
  action?: { label: string; href: string; hint: string };
}

export interface LinkedInKpi {
  k: string; // "Followers"
  v: string; // "8,412"
  d: string; // "+387"
  dk: string; // "+4.8% in 30 days"
  tone: ToneName;
}

export interface LinkedInRow {
  id: string;
  title: string;
  /** "Wed 18 Nov" (Curaçao) */
  date: string;
  /** "Carousel" · "Image" · "Video" · "Document" · "Text" · … */
  format: string;
  url?: string;
  /** Epoch ms (for the 7-day "Posting" card) */
  publishedAt: number;
  impressions: number;
  reactions: number;
  comments: number;
  reposts: number;
  /** Engagement rate in percent, e.g. 7.8 */
  rate: number;
}

/** Section 06 "<page> on LinkedIn": company page analytics, last 30 days vs the 30 before. */
export interface LinkedInSummary {
  page: { name: string; label: string; url: string; followers: number | null; growthPct: number | null };
  /** Curaçao "HH:MM" of the last LinkedIn sync. */
  syncedAt: string;
  /** "Growing, and faster." + the rest of the sentence. */
  lead: string;
  summary: string;
  kpis: LinkedInKpi[];
  /** New followers per week, oldest first (12); label "" = no axis label. */
  weeks: { v: number; l: string }[];
  /** Last 4 weeks vs the 4 before. */
  pace: { last: number; before: number };
  /**
   * Insights. `v` = the headline number shown in the ring (e.g. "3.2×", "Wed"),
   * `pct` = how much of the ring is filled (0–100): the winner's share of
   * winner + runner-up, so a bigger lead = a fuller ring.
   */
  works: { t: string; d: string; v?: string; pct?: number }[];
  /** Optional tip about upcoming posts (needs a content plan). */
  next?: string;
  /** "Best this quarter" / "Best this month" */
  bestLabel: string;
  /** Page engagement rate (percent) — posts at/above it are mint. */
  avgRate: number;
  posts: LinkedInRow[];
}

/** Everything the page renders that comes from an integration. */
/** One open chat in the "YamaMi chat" section (no customer names: the page has no login). */
export interface ChatOpen {
  id: string;
  channel: string;
  /** "2h10 ago" */
  opened: string;
  /** true = nobody has replied yet. */
  noReply: boolean;
  /** No reply and past the first-reply target. */
  late: boolean;
  /** (Re)opened 7+ days ago and still open. */
  older: boolean;
  owner?: string;
  url?: string;
}

/** Section "YamaMi chat" (Freshchat). Absent when Freshchat isn't configured. */
export interface ChatData {
  state: "live" | "pending" | "error";
  /** Shown instead of the numbers while pending / failing. */
  message?: string;
  label: string;
  /** Curaçao time the numbers are from. */
  synced?: string;
  /** First-reply target, e.g. "1h00". */
  target?: string;
  summary?: { lead: string; text: string; tone: ToneName };
  team?: SupportTeam;
  /** Open chats, longest without a reply first. */
  open?: ChatOpen[];
  /** Chats per channel, last 30 days. */
  channels?: { name: string; chats: number; open: number }[];
  /** New chats per Curaçao day, oldest first (14 days). */
  daily?: { label: string; date: string; n: number }[];
  total30?: number;
}

export interface BriefData {
  needs: Need[];
  waiting: WaitingItem[];
  /** Override for the pills above "Waiting on others" (derived when absent). */
  waitingPills?: { t: string; tone: ToneName }[];
  projectGroups: ProjectGroup[];
  pastDecisions: Decision[];
  checks: Check[];
  sources: SourceInfo[];
  /** Extra threads in the energy visual (after needs, posts and late hand-offs). */
  otherPulls: Pull[];
  /** Section 06: LinkedIn company page analytics (sample until connected). */
  linkedin: LinkedInSummary;
  /** Section 07: live support teams, plus teams without a source yet. */
  support: { summary: { lead: string; text: string; tone?: ToneName }; teams: SupportTeam[]; offline: { label: string; text: string }[] };
  /** Today's calendar (focus dial + meeting list). */
  schedule: CalendarEvent[];
  calendarFooter: string;
  /** Section 04: key clients with renewals in the next 60 days. */
  clients: Client[];
  /** Axis labels under the renewal runway (live data); the design's when absent. */
  clientsAxis?: { t: string; left: number; tx: string }[];
  /** Section 05: posts to approve. */
  posts: Post[];
  /** Business pulse strip under the summary cards. */
  pulse: PulseLine[];
  /** Freshchat report shapes (row counts + column names only), shown in /api/health. */
  freshchatReports?: Record<string, { rows: number; columns: string[] }>;
  /** Section "YamaMi chat"; undefined = Freshchat not configured (YamaMi stays in Support team). */
  chat?: ChatData;
  /** Which parts have no live data (rendered as "Not connected"). */
  offline: Partial<Record<OfflinePart, string>>;
  /** true = the design's sample data (BRIEF_DEMO=1), for demos and design checks. */
  demo: boolean;
}
