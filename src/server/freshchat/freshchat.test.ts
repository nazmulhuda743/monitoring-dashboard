import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildBrief } from "../brief";
import { buildChatTeam, parseTime } from "./adapt";
import { parseCsv, unzipFirst } from "./api";

// Wednesday 2 Dec 2026, 10:00 in Curaçao (UTC−4).
const NOW = Date.parse("2026-12-02T14:00:00Z");
const H = 3_600_000;
/** Freshchat-style "YYYY-MM-DD HH:MM:SS" (UTC). */
const ts = (t: number) => new Date(t).toISOString().slice(0, 19).replace("T", " ");
const YM = "YamaMi WhatsApp";

const CREATED: Record<string, string>[] = [
  { conversation_id: "c1", created_at: ts(NOW - 30 * H), reopened: "false", channel_name: YM, group_name: "Buyers" },
  { conversation_id: "c2", created_at: ts(NOW - 10 * H), reopened: "false", channel_name: YM, group_name: "Buyers" },
  { conversation_id: "c3", created_at: ts(NOW - 0.5 * H), reopened: "false", channel_name: YM, group_name: "Sellers" },
  { conversation_id: "c4", created_at: ts(NOW - 5 * H), reopened: "false", channel_name: YM, group_name: "Sellers", conv_url: "https://x.freshchat.com/a/1/inbox/c4", user_name: "Private Customer" },
  { conversation_id: "c5", created_at: ts(NOW - 480 * H), reopened: "false", channel_name: YM, group_name: "Buyers" },
  { conversation_id: "c6", created_at: ts(NOW - 2 * H), reopened: "false", channel_name: "CDS Website", group_name: "Support" },
];
const FRT = [
  { conversation_id: "c1", created_at: ts(NOW - 29.5 * H), value_in_seconds: "1800", agent_id: "a1", agent_name: "Laura P." },
  { conversation_id: "c2", created_at: ts(NOW - 7 * H), value_in_seconds: "10800", agent_id: "a2", agent_name: "Mateo Ortiz" },
  { conversation_id: "c5", created_at: ts(NOW - 479 * H), value_in_seconds: "600", agent_id: "a1", agent_name: "Laura P." },
  { conversation_id: "c6", created_at: ts(NOW - 1 * H), value_in_seconds: "60", agent_id: "a9", agent_name: "CDS agent" },
];
const RESOLVED = [{ conversation_id: "c1", created_at: ts(NOW - 25 * H), agent_id: "a1", agent_name: "Laura P." }];
const ASSIGNED = [
  { conversation_id: "c2", created_at: ts(NOW - 9 * H), agent_id: "a2" },
  { conversation_id: "c4", created_at: ts(NOW - 4.5 * H), agent_id: "a2" },
];

describe("buildChatTeam", () => {
  const { team, check } = buildChatTeam({
    label: "YamaMi support",
    checkSource: "Freshchat · YamaMi",
    created: CREATED,
    firstResponses: FRT,
    resolved: RESOLVED,
    assigned: ASSIGNED,
    agentNames: new Map([["a1", "Laura Pimentel"]]),
    filter: { channels: ["yamami"], groups: [] },
    targetMs: H,
    now: NOW,
  });

  it("counts open, waiting, SLA and reply/solve times for YamaMi chats only", () => {
    expect(team.headline).toBe("3 open · 1 waiting");
    expect(team.metrics).toEqual([
      { k: "Within SLA", v: "33%", tone: "amber" }, // c1 met · c2 late · c4 no reply past 1h
      { k: "Avg 1st reply", v: "1h45" }, // (0h30 + 3h00) / 2
      { k: "Avg to solve", v: "5h00" },
      { k: "Waiting", v: "1", tone: "amber" },
    ]);
    expect(team.note).toBe(
      "1 chat has no reply after 1h00. Longest wait: 5h00. 1 older chat (opened 7+ days ago) is still open in Freshchat. Close it there to clear the backlog.",
    );
    expect(team.noteTone).toBe("amber");
  });

  it("buckets the daily bars by Curaçao day", () => {
    expect(team.trendDays).toEqual(["T", "F", "S", "S", "M", "T", "W"]);
    expect(team.trend).toEqual([null, null, null, null, null, 100, 0]);
  });

  it("one row per person who handles chats, plus unassigned", () => {
    expect(team.agents.map((a) => [a.name, a.open, a.solved, a.firstReply, a.sla, a.status, a.sub])).toEqual([
      ["Mateo Ortiz", 2, 0, "3h00", 0, "slip", "1 waiting for a reply"],
      ["Laura Pimentel", 0, 1, "0h30", 100, "ok", "Chat support"],
      ["Unassigned", 1, 0, "–", 100, "ok", "1 waiting for an owner"],
    ]);
    expect(team.status).toBe("1 person slipping");
  });

  it("lists open chats (longest without a reply first), channels and new chats per day — no customer names", () => {
    const { extras } = buildChatTeam({
      label: "YamaMi support", checkSource: "Freshchat · YamaMi", created: CREATED, firstResponses: FRT, resolved: RESOLVED, assigned: ASSIGNED,
      agentNames: new Map([["a1", "Laura Pimentel"]]), filter: { channels: ["yamami"], groups: [] }, targetMs: H, now: NOW,
    });
    expect(extras.open?.map((c) => [c.id, c.noReply, c.late, c.older, c.opened, c.owner ?? null])).toEqual([
      ["c4", true, true, false, "5h00 ago", "Mateo Ortiz"],
      ["c3", true, false, false, "30 min ago", null],
      ["c2", false, false, false, "10h00 ago", "Mateo Ortiz"],
      ["c5", false, false, true, "20d ago", "Laura Pimentel"],
    ]);
    expect(extras.open?.[0].url).toBe("https://x.freshchat.com/a/1/inbox/c4");
    // An old chat nobody answered is backlog, not "late".
    const old = buildChatTeam({
      label: "YamaMi support", checkSource: "Freshchat · YamaMi", created: [{ conversation_id: "o1", created_at: ts(NOW - 27 * 24 * H), reopened: "false", channel_name: YM }],
      firstResponses: [], resolved: [], assigned: [], agentNames: new Map(), filter: { channels: ["yamami"], groups: [] }, targetMs: H, now: NOW,
    });
    expect(old.extras.open?.map((c) => [c.noReply, c.late, c.older])).toEqual([[true, false, true]]);
    expect(extras.channels).toEqual([{ name: YM, chats: 5, open: 4 }]);
    expect(extras.daily).toHaveLength(14);
    expect(extras.daily?.reduce((n, d) => n + d.n, 0)).toBe(4); // c5 is 20 days old
    expect(extras.summary).toMatchObject({ lead: "Customers are waiting.", tone: "red" });
    expect(extras.summary?.text).toBe("1 chat has had no reply for over 1h00 (longest 5h00). 5 chats in the last 30 days, 4 this week. 33% of this week’s chats got a first reply within 1h00. 1 older chat is still open in Freshchat.");
    expect(JSON.stringify(extras)).not.toContain("Private Customer");
  });

  it("builds the check card", () => {
    expect(check).toEqual({
      source: "Freshchat · YamaMi",
      title: "YamaMi support",
      verdict: "33% of chats answered within 1h00. 1 waiting for a reply. 1 older still open.",
      ok: false,
      metrics: [{ v: "3", k: "open" }, { v: "33%", k: "in SLA" }, { v: "1h45", k: "1st reply" }],
    });
  });
});

describe("helpers", () => {
  it("parses Freshchat times", () => {
    expect(parseTime("2026-12-02 14:00:00")).toBe(NOW);
    expect(parseTime("2026-12-02T10:00:00-04:00")).toBe(NOW);
    expect(parseTime(String(NOW / 1000))).toBe(NOW);
    expect(parseTime("")).toBeNaN();
  });
  it("parses quoted CSV", () => {
    expect(parseCsv('﻿Conversation_ID,Name\r\n"c1","Ortiz, ""M"""\r\nc2,\n')).toEqual([
      { conversation_id: "c1", name: 'Ortiz, "M"' },
      { conversation_id: "c2", name: "" },
    ]);
  });
});

// ---- end to end against a fake Freshchat ----

const toCsv = (rows: Record<string, string>[]) => {
  const keys = Object.keys(rows[0]);
  return [keys.join(","), ...rows.map((r) => keys.map((k) => `"${r[k] ?? ""}"`).join(","))].join("\n");
};
/** A one-file zip (deflated), like report downloads may be. */
function zip(name: string, data: Buffer): Buffer {
  const body = deflateRawSync(data);
  const n = Buffer.from(name);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(0, 6);
  head.writeUInt16LE(8, 8);
  head.writeUInt32LE(body.length, 18);
  head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(n.length, 26);
  return Buffer.concat([head, n, body]);
}

const KEY = "fc_test";
const REPORTS: Record<string, Record<string, string>[]> = {
  "Conversation-Created": CREATED,
  "First-Response-Time": FRT,
  "Conversation-Resolved": RESOLVED,
  "Conversation-Agent-Assigned": ASSIGNED,
};
let server: Server;
let url = "";
const polls: Record<string, number> = {};
const posted: Record<string, unknown>[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (status: number, body: unknown, type = "application/json") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(Buffer.isBuffer(body) ? body : typeof body === "string" ? body : JSON.stringify(body));
    };
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname.startsWith("/files/")) {
      // Download links are signed: no API key must be sent there.
      if (req.headers.authorization) return send(400, "no auth on downloads", "text/plain");
      const event = decodeURIComponent(u.pathname.slice(7));
      const csv = Buffer.from(toCsv(REPORTS[event]));
      return event === "Conversation-Resolved" ? send(200, zip("r.csv", csv), "application/zip") : send(200, csv, "text/csv");
    }
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { message: "Unauthorized" });
    if (req.method === "POST" && u.pathname === "/v2/reports/raw") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw);
        posted.push(body);
        send(202, { id: body.event, link: { rel: "extracts", href: `/reports/raw/${body.event}` } });
      });
      return;
    }
    if (u.pathname.startsWith("/v2/reports/raw/")) {
      const id = decodeURIComponent(u.pathname.slice(16));
      polls[id] = (polls[id] ?? 0) + 1;
      if (polls[id] === 1) return send(200, { id, status: "PENDING" });
      return send(200, { id, status: "COMPLETED", links: [{ link: { rel: "extraction", href: `${url}/files/${encodeURIComponent(id)}` } }] });
    }
    if (u.pathname === "/v2/agents") return send(200, { agents: [{ id: "a1", first_name: "Laura", last_name: "Pimentel" }] });
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(() => server.close());

const env = (key = KEY) => ({
  FRESHCHAT_API_URL: `${url}/v2/`,
  FRESHCHAT_API_KEY: key,
  FRESHCHAT_CHANNELS: "YamaMi",
  FRESHCHAT_POLL_MS: "5",
  STORE_FILE: join(mkdtempSync(join(tmpdir(), "fc-")), "store.json"),
});

describe("buildBrief with Freshchat", () => {
  it("first starts the reports without waiting, then shows the live YamaMi card", async () => {
    const e = env();
    const first = await buildBrief(NOW, e);
    expect(first.chat).toEqual({ state: "pending", label: "YamaMi chat", message: "Freshchat is preparing the YamaMi chat numbers. They will show here in a few minutes." });
    expect(first.support.offline.map((o) => o.label)).toEqual(["CDS support"]);
    expect(posted.slice(-4).map((p) => p.event)).toEqual(["Conversation-Created", "First-Response-Time", "Conversation-Resolved", "Conversation-Agent-Assigned"]);
    expect(posted[posted.length - 4]).toEqual({ start: "2026-11-02T14:00:00.000Z", end: "2026-12-02T14:00:00.000Z", event: "Conversation-Created", format: "csv" });

    const d = await buildBrief(NOW + 60_000, e); // next refresh: reports are ready
    // Its own section; Support team stays Freshdesk only.
    expect(d.chat).toMatchObject({ state: "live", label: "YamaMi chat", synced: "10:00", target: "1h00", total30: 5 });
    expect(d.chat?.team?.headline).toBe("3 open · 1 waiting");
    expect(d.support.teams).toEqual([]);
    expect(d.support.offline.map((o) => o.label)).toEqual(["CDS support"]);
    expect(d.checks.find((c) => c.source === "Freshchat · YamaMi")?.metrics[0]).toEqual({ v: "3", k: "open" });
    expect(d.sources.find((s) => s.name === "Freshchat")).toEqual({ name: "Freshchat", t: "10:00", state: "live" });

    // Within 15 minutes the snapshot is reused: no new reports.
    const before = posted.length;
    const again = await buildBrief(NOW + 5 * 60_000, e);
    expect(posted.length).toBe(before);
    expect(again.chat?.team?.headline).toBe("3 open · 1 waiting");
  });

  it("overnight: a job checked hours later is still read, and an old snapshot stays up while refreshing", async () => {
    const e = env();
    for (const k of Object.keys(polls)) delete polls[k];
    await buildBrief(NOW, e); // starts the reports; nobody opens the page for 3 hours
    const started = posted.length;
    const later = await buildBrief(NOW + 3 * H, e);
    expect(posted.length).toBe(started); // same job, not restarted
    expect(later.chat?.team?.headline).toBe("3 open · 1 waiting");

    // Next morning: snapshot is 10 h old, a new job starts and is still pending → old numbers stay.
    for (const k of Object.keys(polls)) delete polls[k];
    const morning = await buildBrief(NOW + 13 * H, e);
    expect(posted.length).toBe(started + 4);
    expect(morning.chat?.team?.headline).toBe("3 open · 1 waiting");
    expect(morning.sources.find((s) => s.name === "Freshchat")).toMatchObject({ state: "live", t: "10:00" }); // shows when the numbers are from
  });

  it("a page build shows the last snapshot and never starts reports", async () => {
    const e = env();
    const empty = await buildBrief(NOW, { ...e, NEXT_PHASE: "phase-production-build" });
    expect(empty.chat?.state).toBe("pending");
    const before = posted.length;
    for (const k of Object.keys(polls)) delete polls[k];
    await buildBrief(NOW, e); // a normal refresh starts the reports
    await buildBrief(NOW + 60_000, e); // …and saves the snapshot
    const started = posted.length;
    const built = await buildBrief(NOW + 2 * H, { ...e, NEXT_PHASE: "phase-production-build" });
    expect(built.chat).toMatchObject({ state: "live", synced: "10:00" });
    expect(posted.length).toBe(started);
    expect(started).toBe(before + 4);
  });

  it("on a wrong key shows “couldn’t reach Freshchat”", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await buildBrief(NOW, env("wrong"));
    expect(d.support.teams).toEqual([]);
    expect(d.chat).toEqual({ state: "error", label: "YamaMi chat", message: "Couldn’t reach Freshchat just now. Trying again in a few minutes." });
    expect(d.sources.find((s) => s.name === "Freshchat")?.state).toBe("error");
    err.mockRestore();
  });

  it("unzips a stored zip too", () => {
    const data = Buffer.from("a,b\n1,2");
    const z = zip("x.csv", data);
    z.writeUInt16LE(0, 8); // stored
    const stored = Buffer.concat([z.subarray(0, 30 + 5), data]);
    stored.writeUInt32LE(data.length, 18);
    expect(unzipFirst(stored).toString()).toBe("a,b\n1,2");
  });
});
