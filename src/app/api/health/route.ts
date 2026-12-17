import { getBriefData } from "@/server/brief";

/**
 * GET /api/health — is each integration live? Safe to share: never returns
 * tokens or task contents, only states, sync times (Curaçao) and counts.
 * Same 2-minute cache as the page.
 */
export async function GET() {
  const d = await getBriefData();
  const fromClickUp = <T extends { id: string }>(xs: T[]) => xs.filter((x) => x.id.startsWith("cu-")).length;
  return Response.json({
    // Which commit this deployment runs (Vercel system env; "local" elsewhere).
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local",
    // true = BRIEF_DEMO is set (sample data); must be false in production.
    demo: d.demo,
    timeZone: "America/Curacao",
    sources: d.sources,
    clickup: {
      needsYou: fromClickUp(d.needs),
      waitingOnOthers: fromClickUp(d.waiting),
      projects: d.projectGroups.reduce((n, g) => n + g.items.length, 0),
      decisionsThisWeek: d.pastDecisions.filter((x) => x.src === "CLICKUP").length,
    },
    calendar: { meetingsToday: d.schedule.length },
    freshchat: {
      section: d.chat ? { state: d.chat.state, headline: d.chat.team?.headline ?? null, open: d.chat.open?.length ?? null, synced: d.chat.synced ?? null } : null,
      cards: d.support.teams.filter((tm) => tm.label === "YamaMi support").map((tm) => tm.headline),
      reports: d.freshchatReports ?? null,
    },
    freshdesk: Object.fromEntries(d.support.teams.map((tm) => [tm.label, `${tm.headline} · ${tm.status}`])),
  });
}
