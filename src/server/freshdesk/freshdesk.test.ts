import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mockBrief } from "@/data/brief";
import { buildBrief } from "../brief";
import { freshdeskConfigFromEnv, loadFreshdesk } from "./index";
import { buildSupportTeam, fmtHM, isFlooded, mapEscalationNeeds, mapFloodNeed, pickEscalations, splitAutomated, subjectKey, summarizeSupport } from "./adapt";
import type { FdAgent, FdTicket } from "./api";

// Wednesday 2 Dec 2026, 10:00 in Curaçao (UTC−4).
const NOW = Date.parse("2026-12-02T14:00:00Z");
const H = 3_600_000;
const iso = (t: number) => new Date(t).toISOString();
const stats = (first: number | null, resolved: number | null = null) => ({
  first_responded_at: first == null ? null : iso(first),
  resolved_at: resolved == null ? null : iso(resolved),
  closed_at: null,
});
const ticket = (id: number, o: Partial<FdTicket>): FdTicket => ({
  id, subject: `Ticket ${id}`, status: 2, priority: 1, responder_id: 1, group_id: null, company_id: null,
  created_at: iso(NOW), updated_at: iso(NOW), due_by: iso(NOW + 24 * H), fr_due_by: null, ...o,
});

const TICKETS: FdTicket[] = [
  // Replied in 30 min (on time), resolved after 5 h.
  ticket(1, { created_at: iso(NOW - 30 * H), fr_due_by: iso(NOW - 29 * H), status: 4, stats: stats(NOW - 29.5 * H, NOW - 25 * H) }),
  // Replied 3 h after the deadline; still open and past due → overdue.
  ticket(2, { created_at: iso(NOW - 10 * H), fr_due_by: iso(NOW - 9 * H), due_by: iso(NOW - H), responder_id: 2, company_id: 77, subject: "Data export failing", stats: stats(NOW - 6 * H) }),
  // No reply yet, not due yet → not counted in SLA.
  ticket(3, { created_at: iso(NOW - 0.5 * H), fr_due_by: iso(NOW + 0.5 * H), responder_id: 2, stats: stats(null) }),
  // No reply and past the deadline → missed.
  ticket(4, { created_at: iso(NOW - 5 * H), fr_due_by: iso(NOW - 4 * H), responder_id: 2, stats: stats(null) }),
  // Created 20 days ago, still open: counts as open, not in this week's metrics.
  ticket(5, { created_at: iso(NOW - 480 * H), fr_due_by: iso(NOW - 479 * H), stats: stats(NOW - 479.8 * H) }),
];
const AGENTS: FdAgent[] = [
  { id: 1, contact: { name: "Kevin Marte", job_title: "Team lead" } },
  { id: 2, contact: { name: "Carlos Núñez", job_title: "Support engineer" } },
];

describe("buildSupportTeam", () => {
  const { team, check } = buildSupportTeam({ label: "CDS support", tickets: TICKETS, agents: AGENTS, now: NOW });

  it("counts open, overdue, SLA and reply/solve times", () => {
    expect(team.headline).toBe("4 open · 1 overdue");
    expect(team.metrics).toEqual([
      { k: "Within SLA", v: "33%", tone: "amber" }, // 1 of 3 decided tickets
      { k: "Avg 1st reply", v: "2h15" }, // (0h30 + 4h00) / 2
      { k: "Avg to solve", v: "5h00" },
      { k: "Overdue", v: "1", tone: "amber" },
    ]);
    expect(team.note).toBe("Most overdue: #2 Data export failing.");
  });

  it("buckets the daily SLA bars by Curaçao calendar day", () => {
    expect(team.trendDays).toEqual(["T", "F", "S", "S", "M", "T", "W"]);
    expect(team.trend).toEqual([null, null, null, null, null, 100, 0]); // Tue: #1 met · Wed: #2, #4 missed · other days: nothing decided
  });

  it("builds one row per agent, busiest first, flagging who slips", () => {
    expect(team.agents.map((a) => [a.name, a.open, a.solved, a.firstReply, a.sla, a.status, a.sub])).toEqual([
      ["Carlos Núñez", 3, 0, "4h00", 0, "slip", "1 overdue"],
      ["Kevin Marte", 1, 1, "0h30", 100, "ok", "Team lead"],
    ]);
    expect(team.status).toBe("1 person slipping");
  });

  it("shows idle agents and an “Unassigned” row that never counts as a person slipping", () => {
    const orphan = ticket(9, { created_at: iso(NOW - 5 * H), fr_due_by: iso(NOW - 4 * H), responder_id: null, stats: stats(null) });
    const idle = { id: 3, contact: { name: "Ana Ruiz", job_title: "Support agent" } };
    const r = buildSupportTeam({ label: "CDS support", tickets: [...TICKETS, orphan], agents: [...AGENTS, idle], now: NOW });
    expect(r.team.agents.map((a) => [a.name, a.open, a.status, a.unassigned ?? false])).toEqual([
      ["Carlos Núñez", 3, "slip", false],
      ["Kevin Marte", 1, "ok", false],
      ["Ana Ruiz", 0, "ok", false],
      ["Unassigned", 1, "slip", true],
    ]);
    expect(r.team.agents[3].sub).toBe("1 waiting for an owner");
    expect(r.team.status).toBe("1 person slipping");
  });

  it("feeds the CDS card in Everything else", () => {
    expect(check).toMatchObject({ source: "Freshdesk · CDS", ok: false, verdict: "33% answered on time. 1 overdue; details in Support team." });
  });

  it("formats durations like the design", () => {
    expect(fmtHM(72 * 60_000)).toBe("1h12");
    expect(fmtHM(NaN)).toBe("–");
  });

  it("summarizes across teams", () => {
    expect(summarizeSupport(mockBrief.support.teams)).toEqual({
      lead: "Mostly on time.",
      text: "97% of tickets across both teams were answered within SLA. 1 person is behind.",
      tone: "mint",
    });
  });
});

describe("automated mail (e.g. a broken Zapier zap mailing the support inbox)", () => {
  const zap = (id: number, daysAgo: number) =>
    ticket(id, {
      subject: `Possible error on your "Create ClickUp Task when a FD ticket is created" (Sonia) Zap #${id}`,
      created_at: iso(NOW - daysAgo * 24 * H),
      due_by: iso(NOW - H),
      responder_id: null,
      stats: stats(null),
    });
  const flood = Array.from({ length: 25 }, (_, i) => zap(100 + i, i % 10));
  const repeated = Array.from({ length: 100 }, (_, i) => ticket(200 + i, { subject: `Weekly digest ${i + 1} Dec`, responder_id: null, created_at: iso(NOW - 20 * 24 * H) }));
  const form = Array.from({ length: 30 }, (_, i) => ticket(400 + i, { subject: `YamaMi Urgent Request - YM-${i}`, created_at: iso(NOW - 40 * 24 * H) }));
  const { real, automated } = splitAutomated([...TICKETS, ...flood, ...repeated, ...form], NOW);

  it("splits machine-sent and flooding subjects from customer tickets", () => {
    expect(real.map((t) => t.id)).toEqual([1, 2, 3, 4, 5, ...form.map((t) => t.id)]); // 30 identical form subjects stay customers
    expect(automated).toMatchObject({ total: 125, lastWeek: 21 });
    expect(automated.top.map((g) => g.n)).toEqual([100, 25]);
    expect(subjectKey("Re: [#12] Weekly digest – 3 Dec 2026")).toBe("weekly digest #");
  });

  it("leaves them out of the numbers, says so, and raises a flood card", () => {
    const big = { ...automated, lastWeek: 30 };
    const { team, check } = buildSupportTeam({ label: "CDS support", tickets: TICKETS, agents: AGENTS, now: NOW, automated: big });
    expect(team.headline).toBe("4 open · 1 overdue");
    expect(team).toMatchObject({ status: "Flooded", tone: "red", noteTag: "Flood", noteTone: "red" });
    expect(team.note).toMatch(/^125 automated emails \(100× “Weekly digest 1 Dec”, 25× “Possible error on your/);
    expect(check.ok).toBe(false);
    expect(check.verdict).toMatch(/^Flooded: 30 automated emails this week\./);
    expect(summarizeSupport([team]).text).toContain("Automated emails are flooding Freshdesk");
    const need = mapFloodNeed(big, "https://x/a/tickets");
    expect(need).toMatchObject({ id: "fd-flood", tone: "red", due: "30 this week", url: "https://x/a/tickets", overdue: true });
    expect(isFlooded({ ...automated, lastWeek: 19 })).toBe(false);
  });

  it("calls out tickets nobody owns", () => {
    const { team } = buildSupportTeam({ label: "CDS support", tickets: [ticket(9, { responder_id: null })], agents: AGENTS, now: NOW });
    expect(team.status).toBe("1 without an owner");
    expect(summarizeSupport([team])).toMatchObject({ text: expect.stringContaining("1 open ticket has no owner."), tone: "amber" });
  });
});

describe("escalations for “What needs you today”", () => {
  it("picks overdue first, then unanswered past the deadline, then urgent", () => {
    const urgent = ticket(6, { created_at: iso(NOW - 2 * H), fr_due_by: iso(NOW + H), priority: 4, stats: stats(null) });
    const solved = ticket(7, { status: 4, due_by: iso(NOW - 50 * H), stats: stats(null) }); // resolved: never
    const picked = pickEscalations([...TICKETS, urgent, solved], NOW);
    expect(picked.map((e) => [e.t.id, e.kind])).toEqual([[2, "overdue"], [4, "unanswered"], [6, "urgent"]]);
  });

  it("keeps at most 3, the longest-broken first", () => {
    const many = [1, 2, 3, 4, 5].map((i) => ticket(100 + i, { due_by: iso(NOW - i * H), stats: stats(NOW) }));
    expect(pickEscalations(many, NOW).map((e) => e.t.id)).toEqual([105, 104, 103]);
  });

  it("turns them into cards with the company, owner and a link to the ticket", () => {
    const needs = mapEscalationNeeds(pickEscalations(TICKETS, NOW), {
      agents: AGENTS,
      companies: new Map([[77, "Caribbean Telecom"]]),
      now: NOW,
      ticketUrl: (id) => `https://cds.freshdesk.com/a/tickets/${id}`,
    });
    expect(needs[0]).toEqual({
      id: "fd-2",
      short: "Caribbean Telecom",
      energyLabel: "Caribbean Telecom",
      source: "Freshdesk · CDS",
      due: "SLA breached 1h ago",
      tone: "red",
      title: "Caribbean Telecom: Data export failing",
      why: "Ticket #2 is past its resolution deadline. Opened 10h ago, assigned to Carlos Núñez.",
      cta: "Open ticket",
      url: "https://cds.freshdesk.com/a/tickets/2",
      overdue: true,
      color: "#F26B5E",
      decision: { what: "Handled ticket #2 (Caribbean Telecom)", told: "Told: Carlos Núñez", src: "FRESHDESK" },
    });
    expect(needs[1]).toMatchObject({ id: "fd-4", title: "Ticket 4", due: "No reply · 4h late", short: "ticket #4", tone: "red" });
  });
});

// ---- End to end: buildBrief against a fake Freshdesk API ----

const KEY = "fd_test_key";
let server: Server;
let url = "";
const calls: string[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    calls.push(req.url ?? "");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Basic ${Buffer.from(`${KEY}:X`).toString("base64")}`) return send(401, { code: "invalid_credentials" });
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/api/v2/tickets") return send(200, u.searchParams.get("page") === "1" ? TICKETS : []);
    if (u.pathname === "/api/v2/agents") return send(200, AGENTS);
    if (u.pathname === "/api/v2/companies/77") return send(200, { id: 77, name: "Caribbean Telecom" });
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(() => server.close());

const env = (key = KEY) => ({ FRESHDESK_DOMAIN: "caribglobaldataservices.freshdesk.com", FRESHDESK_API_KEY: key, FRESHDESK_API_URL: url });

describe("buildBrief with Freshdesk", () => {
  it("shows the live CDS card, check and escalations; YamaMi stays not connected", async () => {
    const d = await buildBrief(NOW, env());
    expect(d.support.teams.map((t) => [t.label, t.headline])).toEqual([["CDS support", "4 open · 1 overdue"]]);
    expect(d.support.offline.map((o) => o.label)).toEqual(["YamaMi support"]);
    expect(d.support.summary.text).toBe("33% of CDS support tickets were answered within SLA. 1 person is behind.");
    const cds = d.checks.find((c) => c.source === "Freshdesk · CDS");
    expect(cds?.offline).toBeUndefined();
    expect(cds).toMatchObject({ metrics: [{ v: "4", k: "open" }, { v: "33%", k: "in SLA" }, { v: "2h15", k: "1st reply" }] });
    expect(d.checks.find((c) => c.source === "Freshdesk · YamaMi")?.offline).toBe("YamaMi chat (Freshchat) isn’t connected yet.");
    expect(d.needs.map((n) => [n.id, n.title])).toEqual([["fd-2", "Caribbean Telecom: Data export failing"], ["fd-4", "Ticket 4"]]);
    expect(d.sources.find((s) => s.name === "Freshdesk")).toEqual({ name: "Freshdesk", t: "10:00", state: "live" });
    expect(calls.some((c) => c.includes("updated_since=2026-11-02T14%3A00%3A00Z") && c.includes("include=stats"))).toBe(true);
  });

  it("in demo mode replaces only the sample CDS card and the sample escalation", async () => {
    const d = await buildBrief(NOW, { ...env(), BRIEF_DEMO: "1" });
    expect(d.support.teams.map((t) => [t.label, t.headline])).toEqual([
      ["CDS support", "4 open · 1 overdue"],
      ["YamaMi support", "21 open · 1 overdue"], // sample
    ]);
    expect(d.support.summary.text).toBe("66% of tickets across both teams were answered within SLA. 1 person is behind.");
    expect(d.needs.map((n) => n.source)).toEqual(["Freshdesk · CDS", "Freshdesk · CDS", "Calendar", "LinkedIn · Personal", "ClickUp · YamaMi"]);
  });

  it("on a wrong key shows “couldn’t reach Freshdesk” instead of numbers", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await buildBrief(NOW, env("wrong"));
    expect(d.support.teams).toEqual([]);
    expect(d.support.offline[0]).toEqual({ label: "CDS support", text: "Couldn’t reach Freshdesk just now. Trying again in a few minutes." });
    expect(d.needs).toEqual([]);
    expect(d.sources.find((s) => s.name === "Freshdesk")?.state).toBe("error");
    expect(err).toHaveBeenCalledWith(expect.stringContaining("Freshdesk failed"), expect.stringContaining("401"));
    err.mockRestore();
  });

  it("counts open and overdue tickets per company for Key clients", async () => {
    const fd = await loadFreshdesk(freshdeskConfigFromEnv(env())!, NOW);
    expect(fd.byCompany).toEqual({ "caribbean telecom": { open: 1, overdue: 1 } });
  });

  it("without settings: not connected, no sample numbers", async () => {
    const d = await buildBrief(NOW, {});
    expect(d.support).toEqual({ summary: { lead: "", text: "" }, teams: [], offline: expect.any(Array) });
    expect(d.demo).toBe(false);
  });
});
