import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mockBrief } from "@/data/brief";
import { NOW } from "@/test/clickup-fixtures";
import { FAKE_TOKEN, startFakeClickUp } from "@/test/fake-clickup";
import { buildBrief } from "./brief";

let fake: Awaited<ReturnType<typeof startFakeClickUp>>;
beforeAll(async () => {
  fake = await startFakeClickUp();
});
afterAll(() => fake.server.close());

const env = (token = FAKE_TOKEN) => ({ CLICKUP_API_TOKEN: token, CLICKUP_API_URL: fake.url, BRIEF_DEMO: "1" });
const liveEnv = (token = FAKE_TOKEN) => ({ CLICKUP_API_TOKEN: token, CLICKUP_API_URL: fake.url });

describe("buildBrief", () => {
  it("in demo mode without a token shows the sample brief unchanged", async () => {
    const d = await buildBrief(NOW, { BRIEF_DEMO: "1" });
    expect(d).toEqual(mockBrief);
    expect(d.sources.find((s) => s.name === "ClickUp")?.state).toBe("mock");
  });

  it("demo + ClickUp: live ClickUp items replace the sample ClickUp items only", async () => {
    const d = await buildBrief(NOW, env());

    // Needs: sample Freshdesk/Calendar/LinkedIn items stay, sample ClickUp one is replaced.
    expect(d.needs.map((n) => n.source)).toEqual([
      "Freshdesk · CDS",
      "Calendar",
      "LinkedIn · Personal",
      "ClickUp · Caribglobal Data Services",
      "ClickUp · YamaMi",
    ]);
    // Waiting: only live ClickUp hand-offs (sample had no non-ClickUp ones... except Freshdesk).
    expect(d.waiting.filter((w) => w.asked.includes("Freshdesk")).map((w) => w.who)).toEqual(["Kevin Marte"]);
    expect(d.waiting.filter((w) => w.id.startsWith("cu-")).length).toBe(5);
    expect(d.waitingPills).toBeUndefined();

    // Projects come from ClickUp spaces/lists.
    expect(d.projectGroups.map((g) => g.label)).toEqual(["Caribglobal Data Services", "YamaMi"]);
    expect(d.projectGroups[0].items[0]).toMatchObject({ name: "Caribbean Telecom renewal", s: "risk" });

    // Decisions: live ClickUp + sample Freshdesk.
    expect(d.pastDecisions.map((x) => x.src)).toEqual(["CLICKUP", "FRESHDESK"]);

    // Team card + source status (sync time in Curaçao).
    expect(d.checks.find((c) => c.source === "ClickUp")?.verdict).toBe("3 overdue, 1 with no owner.");
    expect(d.sources.find((s) => s.name === "ClickUp")).toEqual({ name: "ClickUp", t: "09:37", state: "live" });
    expect(d.sources.find((s) => s.name === "Freshdesk")?.state).toBe("mock");
  });

  it("CLICKUP_USER picks whose tasks are “mine” when the token belongs to someone else", async () => {
    const asBionda = await buildBrief(NOW, liveEnv());
    const asKevin = await buildBrief(NOW, { ...liveEnv(), CLICKUP_USER: "KEVIN@example.com" });
    expect(asKevin.needs.map((n) => n.title)).toContain("Root cause report for #4821");
    expect(asKevin.needs.map((n) => n.title)).not.toEqual(asBionda.needs.map((n) => n.title));
    expect(asKevin.waiting.map((w) => w.what)).toContain("Someone else's hand-off");
    const byId = await buildBrief(NOW, { ...liveEnv(), CLICKUP_USER: "3" });
    expect(byId.needs).toEqual(asKevin.needs);
  });

  it("an unknown CLICKUP_USER is an error, not the token owner's data", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await buildBrief(NOW, { ...liveEnv(), CLICKUP_USER: "nobody@example.com" });
    expect(d.sources.find((s) => s.name === "ClickUp")?.state).toBe("error");
    expect(d.needs).toEqual([]);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("ClickUp failed"), expect.stringContaining("not a member"));
    err.mockRestore();
  });

  it("demo + bad token keeps the sample brief and marks ClickUp as error", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await buildBrief(NOW, env("pk_wrong"));
    expect(d.needs).toEqual(mockBrief.needs);
    expect(d.sources.find((s) => s.name === "ClickUp")?.state).toBe("error");
    expect(err).toHaveBeenCalledWith(expect.stringContaining("ClickUp failed"), expect.stringContaining("401"));
    err.mockRestore();
  });

  it("stays well under ClickUp's rate limit", async () => {
    fake.calls.length = 0;
    await buildBrief(NOW, env());
    expect(fake.calls.length).toBeLessThan(30);
  });

  it("without any source shows no sample data: every part says not connected", async () => {
    const d = await buildBrief(NOW, {});
    expect(d.demo).toBe(false);
    expect([d.needs, d.waiting, d.projectGroups, d.pastDecisions, d.schedule, d.clients, d.posts, d.pulse, d.otherPulls, d.support.teams]).toEqual([[], [], [], [], [], [], [], [], [], []]);
    expect(Object.keys(d.offline).sort()).toEqual(["calendar", "clients", "content", "decisions", "linkedin", "projects", "pulse", "waiting"]);
    expect(d.checks.every((c) => c.offline && c.metrics.length === 0)).toBe(true);
    expect(d.sources.every((s) => s.state === "off" && s.t === "")).toBe(true);
  });

  it("with ClickUp only: ClickUp parts are live, the rest stays not connected", async () => {
    const d = await buildBrief(NOW, liveEnv());
    expect(d.needs.every((n) => n.source.startsWith("ClickUp"))).toBe(true);
    expect(d.needs.length).toBeGreaterThan(0);
    expect(d.waiting.every((w) => w.id.startsWith("cu-"))).toBe(true);
    expect(d.projectGroups.map((g) => g.label)).toEqual(["Caribglobal Data Services", "YamaMi"]);
    expect(d.pastDecisions.every((x) => x.src === "CLICKUP")).toBe(true);
    expect(d.otherPulls.every((p) => p.t !== "Banco del Sur")).toBe(true);
    expect(Object.keys(d.offline).sort()).toEqual(["calendar", "clients", "content", "linkedin", "pulse"]);
    expect(d.checks.find((c) => c.source === "ClickUp")?.offline).toBeUndefined();
    expect(d.checks.find((c) => c.source === "Calendar")?.offline).toBe("Google Calendar isn’t connected yet.");
  });

  it("with a bad ClickUp token says it couldn't reach ClickUp", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await buildBrief(NOW, liveEnv("pk_wrong"));
    expect(d.offline.projects).toBe("Couldn’t reach ClickUp just now. Trying again in a few minutes.");
    expect(d.checks.find((c) => c.source === "ClickUp")?.offline).toBe("Couldn’t reach ClickUp just now. Trying again in a few minutes.");
    expect(d.projectGroups).toEqual([]);
    err.mockRestore();
  });
});

