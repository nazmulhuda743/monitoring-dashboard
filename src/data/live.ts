/**
 * Server-side data loader. Uses live sources where they are configured and
 * falls back to the mock data in brief.ts where they are not, so the page
 * always renders.
 *
 * Currently live: Freshdesk (CDS support). Everything else is still mock.
 */
import { cacheLife } from "next/cache";
import { checks as mockChecks, supportSummary as mockSummary, supportTeams as mockTeams } from "./brief";
import { buildSupportTeam } from "./support-metrics";
import type { Check, SupportTeam } from "./types";
import { freshdeskConfig, listAgents, listTicketsSince } from "@/lib/freshdesk";

export interface SupportData {
  summary: { lead: string; text: string };
  teams: SupportTeam[];
  checks: Check[];
  /** Which source fed the CDS card. */
  cdsSource: "freshdesk" | "mock";
}

const DAY = 86_400_000;

const slaOf = (tm: SupportTeam) => Number.parseInt(tm.metrics.find((m) => m.k === "Within SLA")?.v ?? "", 10);

function summarize(teams: SupportTeam[]) {
  const slas = teams.map(slaOf).filter(Number.isFinite);
  const avg = slas.length ? Math.round(slas.reduce((a, b) => a + b, 0) / slas.length) : NaN;
  const slipping = teams.reduce((n, tm) => n + tm.agents.filter((a) => a.status === "slip").length, 0);
  const min = Math.min(...slas);
  const lead = min >= 95 ? "On time." : min >= 90 ? "Mostly on time." : "Falling behind.";
  const who = slipping === 0 ? "Nobody is behind." : `${slipping} ${slipping === 1 ? "person is" : "people are"} behind.`;
  return {
    lead,
    text: Number.isFinite(avg) ? `${avg}% of tickets across both teams were answered within SLA. ${who}` : who,
  };
}

export async function getSupportData(): Promise<SupportData> {
  "use cache";
  cacheLife("minutes");

  const mock: SupportData = { summary: mockSummary, teams: mockTeams, checks: mockChecks, cdsSource: "mock" };
  const cfg = freshdeskConfig();
  if (!cfg) return mock;

  try {
    const now = Date.now();
    const [tickets, agents] = await Promise.all([listTicketsSince(cfg, new Date(now - 30 * DAY)), listAgents(cfg)]);
    const { team, check } = buildSupportTeam({
      label: "CDS support",
      tickets,
      agents,
      now,
      timeZone: process.env.BRIEF_TIMEZONE || "America/Santo_Domingo",
    });
    const teams = [team, ...mockTeams.filter((tm) => tm.label !== "CDS support")];
    return {
      summary: summarize(teams),
      teams,
      checks: mockChecks.map((c) => (c.source === "Freshdesk · CDS" ? check : c)),
      cdsSource: "freshdesk",
    };
  } catch (err) {
    console.error("[brief] Freshdesk unavailable, showing mock support data:", err instanceof Error ? err.message : err);
    return mock;
  }
}
