import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { mockBrief } from "@/data/brief";
import type { BriefData, Check, OfflinePart, SourceInfo } from "@/data/types";
import { formatBusinessTime } from "@/lib/business-time";
import { calendlyConfigFromEnv, loadCalendly } from "./calendly";
import { clickUpConfigFromEnv, loadClickUp } from "./clickup";
import { crmClientsConfigFromEnv, loadCrmClients } from "./crm";
import { FreshchatPending, freshchatConfigFromEnv, loadFreshchat } from "./freshchat";
import { freshdeskConfigFromEnv, loadFreshdesk } from "./freshdesk";
import { summarizeSupport } from "./freshdesk/adapt";
import { mapLinkedInCheck } from "./linkedin/adapt";
import { linkedInConfigFromEnv, loadLinkedIn } from "./linkedin";
import { getStore } from "./store";

/**
 * The page's data. Only real data is shown: every part starts as
 * "not connected" and each configured integration fills in its own part.
 * A failing integration shows a "couldn't reach … retrying" note instead.
 *
 * BRIEF_DEMO=1 starts from the design's sample data instead (demos and the
 * pixel comparison with the design); integrations still patch in on top.
 *
 * Cached with the "brief" profile (next.config.ts): served instantly, refreshed
 * in the background about every 2 minutes.
 */
export async function getBriefData(): Promise<BriefData> {
  "use cache";
  cacheLife("brief");
  cacheTag("brief"); // revalidated when LinkedIn gets connected
  return buildBrief(Date.now());
}

/** What each part shows while its source isn't connected. */
export const OFFLINE: Record<OfflinePart, string> = {
  calendar: "No calendar is connected yet. Today’s meetings and meeting prep will show here (Calendly or Google Calendar).",
  waiting: "ClickUp isn’t connected. Tasks you hand off to others will show here.",
  projects: "ClickUp isn’t connected. Every project’s status will show here.",
  decisions: "ClickUp isn’t connected. Tasks tagged “decision” will show here.",
  clients: "The CRM isn’t connected yet. Renewal dates, contract values and client health will show here.",
  content: "No content source yet. LinkedIn doesn’t share personal drafts, so posts to approve need the team’s scheduling tool or a shared list.",
  linkedin: "LinkedIn isn’t connected yet. Page followers and post results will show here once LinkedIn approves the app.",
  pulse: "Not connected yet: YamaMi orders and CDS revenue need a source.",
};
const OFFLINE_CHECK: Record<string, string> = {
  "Freshdesk · CDS": "Freshdesk isn’t connected yet.",
  "Freshdesk · YamaMi": "YamaMi chat (Freshchat) isn’t connected yet.",
  ClickUp: "ClickUp isn’t connected yet.",
  LinkedIn: "LinkedIn isn’t connected yet.",
  Calendar: "No calendar is connected yet.",
};
const SUPPORT_OFFLINE = {
  cds: { label: "CDS support", text: "Freshdesk isn’t connected yet. Tickets, reply times and each agent’s SLA will show here." },
  yamami: { label: "YamaMi support", text: "YamaMi chat (Freshchat) isn’t connected yet. Open chats, reply times and who is answering will show here." },
};
const CHAT_LABEL = "YamaMi chat";
const failed = (source: string) => `Couldn’t reach ${source} just now. Trying again in a few minutes.`;

/** The brief with nothing connected: no sample numbers anywhere. */
export function offlineBrief(): BriefData {
  const offlineCheck = (c: Check): Check => ({ source: c.source, title: c.title, verdict: "", ok: true, metrics: [], offline: OFFLINE_CHECK[c.source] ?? "Not connected yet." });
  return {
    ...structuredClone(mockBrief),
    needs: [],
    waiting: [],
    waitingPills: undefined,
    projectGroups: [],
    pastDecisions: [],
    sources: mockBrief.sources.map((s) => ({ name: s.name, t: "", state: "off" as const })),
    checks: mockBrief.checks.map(offlineCheck),
    otherPulls: [],
    support: { summary: { lead: "", text: "" }, teams: [], offline: [SUPPORT_OFFLINE.cds, SUPPORT_OFFLINE.yamami] },
    schedule: [],
    calendarFooter: "",
    clients: [],
    posts: [],
    pulse: [],
    offline: { ...OFFLINE },
    demo: false,
  };
}

const isOn = (v?: string) => v === "1" || v?.toLowerCase() === "true";

export async function buildBrief(now: number, env: Record<string, string | undefined> = process.env): Promise<BriefData> {
  const demo = isOn(env.BRIEF_DEMO);
  const data: BriefData = demo ? structuredClone(mockBrief) : offlineBrief();
  const setSource = (name: SourceInfo["name"], patch: Partial<SourceInfo>) => {
    data.sources = data.sources.map((s) => (s.name === name ? { ...s, ...patch } : s));
  };
  const setCheck = (source: string, patch: Partial<Check>) => {
    data.checks = data.checks.map((c) => (c.source === source ? { ...c, ...patch } : c));
  };
  /** Mark parts as live (clear their "not connected" note). */
  const online = (...parts: OfflinePart[]) => parts.forEach((p) => delete data.offline[p]);
  /** Mark parts as failing (only matters outside demo mode). */
  const failing = (msg: string, ...parts: OfflinePart[]) => {
    if (!demo) parts.forEach((p) => (data.offline[p] = msg));
  };

  const cfg = clickUpConfigFromEnv(env);
  if (cfg) {
    try {
      const cu = await loadClickUp(cfg, now);
      // Live ClickUp items replace the sample ClickUp items; other sources stay.
      data.needs = [...data.needs.filter((n) => !n.source.startsWith("ClickUp")), ...cu.needs];
      data.waiting = [...data.waiting.filter((w) => !w.asked.includes("ClickUp")), ...cu.waiting];
      data.waitingPills = undefined; // derive from the live list
      data.projectGroups = cu.projectGroups;
      data.pastDecisions = [...cu.decisions, ...data.pastDecisions.filter((d) => d.src !== "CLICKUP")];
      data.checks = data.checks.map((c) => (c.source === "ClickUp" ? cu.teamCheck : c));
      // Energy visual: projects that need watching instead of the sample ones.
      data.otherPulls = [
        ...cu.projectGroups.flatMap((g) => g.items).filter((p) => p.s === "risk" || p.s === "watch").slice(0, 3).map((p) => ({ c: p.s === "risk" ? "#F26B5E" : "#F5B13D", t: p.name.length > 18 ? `${p.name.slice(0, 17)}…` : p.name })),
        ...data.otherPulls.filter((p) => p.t === "Banco del Sur"), // from Key clients (not ClickUp)
      ];
      online("waiting", "projects", "decisions");
      setSource("ClickUp", { state: "live", t: formatBusinessTime(new Date(now)) });
    } catch (err) {
      console.error("[brief] ClickUp failed:", err instanceof Error ? err.message : err);
      failing(failed("ClickUp"), "waiting", "projects", "decisions");
      if (!demo) setCheck("ClickUp", { offline: failed("ClickUp") });
      setSource("ClickUp", { state: "error" });
    }
  }

  const fdCfg = freshdeskConfigFromEnv(env);
  let ticketsByCompany: Record<string, { open: number; overdue: number }> = {};
  if (fdCfg) {
    try {
      const fd = await loadFreshdesk(fdCfg, now);
      ticketsByCompany = fd.byCompany;
      // Live CDS card replaces the sample one; YamaMi support stays as it was.
      const others = data.support.teams.filter((tm) => tm.label !== "CDS support");
      const teams = [fd.team, ...others];
      data.support = { teams, summary: summarizeSupport(teams), offline: data.support.offline.filter((o) => o.label !== "CDS support") };
      data.checks = data.checks.map((c) => (c.source === "Freshdesk · CDS" ? fd.check : c));
      // Live escalations replace the sample Freshdesk "needs you" items.
      data.needs = [...fd.needs, ...data.needs.filter((n) => !n.source.startsWith("Freshdesk"))];
      setSource("Freshdesk", { state: "live", t: formatBusinessTime(new Date(now)) });
    } catch (err) {
      console.error("[brief] Freshdesk failed:", err instanceof Error ? err.message : err);
      if (!demo) {
        data.support.offline = data.support.offline.map((o) => (o.label === "CDS support" ? { ...o, text: failed("Freshdesk") } : o));
        setCheck("Freshdesk · CDS", { offline: failed("Freshdesk") });
      }
      setSource("Freshdesk", { state: "error" });
    }
  }

  const crmCfg = crmClientsConfigFromEnv(env);
  if (crmCfg) {
    if (!data.sources.some((s) => s.name === "CRM")) data.sources = [...data.sources, { name: "CRM", t: "", state: "off" }];
    try {
      const crm = await loadCrmClients(crmCfg, ticketsByCompany, now);
      data.clients = crm.clients;
      data.clientsAxis = crm.axis;
      // Energy visual: clients at risk instead of the sample one.
      data.otherPulls = [
        ...data.otherPulls.filter((p) => p.t !== "Banco del Sur"),
        ...crm.clients.filter((c) => c.h === "risk").slice(0, 2).map((c) => ({ c: "#F26B5E", t: c.name.length > 18 ? `${c.name.slice(0, 17)}…` : c.name })),
      ];
      online("clients");
      setSource("CRM", { state: "live", t: formatBusinessTime(new Date(now)) });
    } catch (err) {
      console.error("[brief] CRM failed:", err instanceof Error ? err.message : err);
      failing(failed("the CRM"), "clients");
      setSource("CRM", { state: "error" });
    }
  }

  const fcCfg = freshchatConfigFromEnv(env);
  if (fcCfg) {
    if (!data.sources.some((s) => s.name === "Freshchat")) data.sources = [...data.sources, { name: "Freshchat", t: "", state: "off" }];
    try {
      // Never wait for Freshchat's reports while building (use the last snapshot), or on Vercel without a store.
      const fcStore = getStore(env);
      const building = env.NEXT_PHASE === "phase-production-build";
      if (!fcStore && (env.VERCEL || building)) throw new FreshchatPending("no store");
      const fc = await loadFreshchat(fcCfg, fcStore, now, { readOnly: building });
      const synced = formatBusinessTime(new Date(fc.fetchedAt));
      if (demo) {
        // Demo: the live chat card replaces the sample YamaMi card in Support team.
        const teams = [...data.support.teams.filter((tm) => tm.label !== "YamaMi support" && tm.label !== fc.team.label), fc.team];
        data.support = { teams, summary: summarizeSupport(teams), offline: data.support.offline.filter((o) => o.label !== "YamaMi support") };
      } else {
        // Live: YamaMi chat gets its own section; Support team is Freshdesk only.
        data.chat = { state: "live", label: CHAT_LABEL, synced, team: fc.team, ...fc.extras };
      }
      data.checks = data.checks.map((c) => (c.source === "Freshdesk · YamaMi" ? fc.check : c));
      data.freshchatReports = fc.reports;
      setSource("Freshchat", { state: "live", t: synced });
    } catch (err) {
      const pending = err instanceof FreshchatPending;
      if (!pending) console.error("[brief] Freshchat failed:", err instanceof Error ? err.message : err);
      const msg = pending ? "Freshchat is preparing the YamaMi chat numbers. They will show here in a few minutes." : failed("Freshchat");
      if (!demo) {
        data.chat = { state: pending ? "pending" : "error", label: CHAT_LABEL, message: msg };
        setCheck("Freshdesk · YamaMi", { offline: msg });
      }
      setSource("Freshchat", pending ? { state: "setup", t: "preparing" } : { state: "error" });
    }
  }

  if (data.chat) data.support.offline = data.support.offline.filter((o) => o.label !== "YamaMi support");

  const calCfg = calendlyConfigFromEnv(env);
  if (calCfg) {
    try {
      const cal = await loadCalendly(calCfg, now);
      data.schedule = cal.schedule;
      data.calendarFooter = cal.footer;
      data.checks = data.checks.map((c) => (c.source === "Calendar" ? cal.check : c));
      online("calendar");
      setSource("Calendar", { state: "live", t: formatBusinessTime(new Date(now)) });
    } catch (err) {
      console.error("[brief] Calendly failed:", err instanceof Error ? err.message : err);
      failing(failed("Calendly"), "calendar");
      if (!demo) setCheck("Calendar", { offline: failed("Calendly") });
      setSource("Calendar", { state: "error" });
    }
  }

  const li = linkedInConfigFromEnv(env);
  if (li) {
    try {
      const r = await loadLinkedIn(li, getStore(env), now);
      if (r.summary) {
        // Live page analytics replace the sample section 06.
        data.linkedin = { ...r.summary, syncedAt: r.state === "live" ? formatBusinessTime(new Date(r.fetchedAt)) : r.summary.syncedAt };
        const check = mapLinkedInCheck(r.summary, now);
        data.checks = data.checks.map((c) => (c.source === "LinkedIn" ? check : c));
        online("linkedin");
      } else if (r.state === "setup" && !demo) {
        data.offline.linkedin = `LinkedIn is ready to connect. Use “${r.action?.label ?? "connect"}” under Sources in the sidebar.`;
      } else if (r.state !== "live") {
        failing(failed("LinkedIn"), "linkedin");
      }
      if (r.state === "live") setSource("LinkedIn", { state: r.action ? "setup" : "live", t: formatBusinessTime(new Date(r.fetchedAt)), action: r.action });
      else if (r.state === "setup") setSource("LinkedIn", { state: "setup", action: r.action });
      else setSource("LinkedIn", { state: "error" });
    } catch (err) {
      console.error("[brief] LinkedIn failed:", err instanceof Error ? err.message : err);
      failing(failed("LinkedIn"), "linkedin");
      setSource("LinkedIn", { state: "error" });
    }
  }
  return data;
}
