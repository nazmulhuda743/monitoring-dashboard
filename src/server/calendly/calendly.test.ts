import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildBrief } from "../brief";
import type { CalEvent, CalInvitee } from "./api";

// Wednesday 2 Dec 2026, 10:00 in Curaçao (UTC−4).
const NOW = Date.parse("2026-12-02T14:00:00Z");
const TOKEN = "cal_test";
const API = "https://api.calendly.com";
const ev = (id: string, name: string, start: string, end: string, o: Partial<CalEvent> = {}): CalEvent => ({
  uri: `${API}/scheduled_events/${id}`,
  name,
  status: "active",
  start_time: start,
  end_time: end,
  location: { type: "google_conference", join_url: "https://meet.google.com/x" },
  invitees_counter: { total: 1, active: 1, limit: 1 },
  ...o,
});
const EVENTS: CalEvent[] = [
  ev("mon", "Weekly sync", "2026-11-30T13:00:00Z", "2026-11-30T14:00:00Z"),
  ev("a", "Intro call", "2026-12-02T12:30:00Z", "2026-12-02T13:00:00Z"), // 08:30–09:00
  ev("b", "Partner workshop", "2026-12-02T18:00:00Z", "2026-12-02T19:30:00Z", { location: { type: "zoom" }, invitees_counter: { total: 2, active: 2, limit: 5 } }), // 14:00–15:30
  ev("thu1", "Demo", "2026-12-03T14:00:00Z", "2026-12-03T14:30:00Z"),
  ev("thu2", "Demo 2", "2026-12-03T16:00:00Z", "2026-12-03T16:30:00Z"),
];
const INVITEES: Record<string, CalInvitee[]> = {
  a: [{ name: "Maria Lopez", email: "maria@example.com", status: "active", created_at: "2026-11-30T15:00:00Z", questions_and_answers: [{ question: "What would you like to discuss?", answer: "Moving our data to your Curaçao data center", position: 0 }, { question: "Company", answer: "Aqualectra", position: 1 }] }],
  b: [{ name: "Jan de Vries", status: "active" }, { name: "Ana Ruiz", status: "active" }],
};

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
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { title: "Unauthenticated" });
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/users/me") return send(200, { resource: { uri: `${API}/users/ME`, name: "Bionda Fonseca" } });
    if (u.pathname === "/scheduled_events") {
      const from = Date.parse(u.searchParams.get("min_start_time") ?? "");
      const to = Date.parse(u.searchParams.get("max_start_time") ?? "");
      const xs = EVENTS.filter((e) => Date.parse(e.start_time) >= from && Date.parse(e.start_time) < to);
      return send(200, { collection: xs, pagination: { next_page: null } });
    }
    const m = u.pathname.match(/^\/scheduled_events\/([^/]+)\/invitees$/);
    if (m) return send(200, { collection: INVITEES[m[1]] ?? [], pagination: { next_page: null } });
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(() => server.close());

const env = (token = TOKEN) => ({ CALENDLY_API_TOKEN: token, CALENDLY_API_URL: url });

describe("buildBrief with Calendly", () => {
  it("shows today's meetings with booking answers as prep, and the week card", async () => {
    const d = await buildBrief(NOW, env());
    expect(d.offline.calendar).toBeUndefined();
    expect(d.schedule.map((e) => [e.t, e.title, e.start, e.end, e.meta])).toEqual([
      ["08:30", "Intro call", 8.5, 9, "30 min · Google Meet · Maria Lopez"],
      ["14:00", "Partner workshop", 14, 15.5, "1 h 30 min · Zoom · 2 invitees"],
    ]);
    expect(d.schedule[0].prep).toEqual({
      goal: "Moving our data to your Curaçao data center",
      with: "Maria Lopez",
      ctx: [{ src: "CALENDLY", t: "Company: Aqualectra" }],
      last: "Booked 2 days ago via Calendly.",
    });
    expect(d.schedule[1].prep).toMatchObject({ goal: "No notes from the invitee.", with: "Jan de Vries, Ana Ruiz", ctx: [] });
    expect(d.calendarFooter).toBe("Last meeting ends 15:30. Calendly bookings only.");
    expect(d.checks.find((c) => c.source === "Calendar")).toMatchObject({
      verdict: "5 Calendly meetings, 4h booked. Wednesday is the busiest.",
      metrics: [{ v: "5", k: "meetings" }, { v: "4h", k: "booked" }, { v: "Wed", k: "busiest" }],
    });
    expect(d.sources.find((s) => s.name === "Calendar")).toEqual({ name: "Calendar", t: "10:00", state: "live" });
    // Monday 00:00 → Sunday 24:00 Curaçao, active events only; invitees only for today's two.
    expect(calls.some((c) => c.includes("min_start_time=2026-11-30T04%3A00%3A00.000Z") && c.includes("max_start_time=2026-12-07T04%3A00%3A00.000Z") && c.includes("status=active"))).toBe(true);
    expect(calls.filter((c) => c.includes("/invitees")).length).toBe(2);
  });

  it("never puts invitee emails on the page", async () => {
    const d = await buildBrief(NOW, env());
    expect(JSON.stringify(d)).not.toContain("maria@example.com");
  });

  it("on a wrong token shows “couldn’t reach Calendly”", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await buildBrief(NOW, env("wrong"));
    expect(d.schedule).toEqual([]);
    expect(d.offline.calendar).toBe("Couldn’t reach Calendly just now. Trying again in a few minutes.");
    expect(d.sources.find((s) => s.name === "Calendar")?.state).toBe("error");
    expect(err).toHaveBeenCalledWith(expect.stringContaining("Calendly failed"), expect.stringContaining("401"));
    err.mockRestore();
  });
});
