import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkFreshdesk, subjectKey } from "./check";

const KEY = "fd_test";
const NOW = Date.parse("2026-12-09T12:00:00Z");
const DAY = 86_400_000;
let server: Server;
let url = "";

const ticket = (id: number, daysAgo: number, extra: Record<string, unknown> = {}) => ({
  id,
  subject: `Ticket ${id}`,
  status: 2,
  source: 1,
  responder_id: null,
  group_id: 1,
  created_at: new Date(NOW - daysAgo * DAY).toISOString(),
  updated_at: new Date(NOW - daysAgo * DAY).toISOString(),
  due_by: null,
  ...extra,
});
const all = [
  ...Array.from({ length: 6 }, (_, i) => ticket(100 + i, 3 + i, { subject: `Weekly digest – ${i + 1} Dec 2026` })),
  ticket(90, 20, { source: 7, responder_id: 5, status: 4, subject: "Private customer question" }),
];

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Basic ${Buffer.from(`${KEY}:X`).toString("base64")}`) return send(401, {});
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/api/v2/search/tickets") return send(200, { total: u.searchParams.get("query")?.includes("status:2") ? 6 : 1, results: [] });
    if (u.pathname === "/api/v2/tickets") return send(200, u.searchParams.get("page") === "2" ? [] : all);
    if (u.pathname === "/api/v2/groups") return send(200, [{ id: 1, name: "Support" }]);
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(() => server.close());

describe("Freshdesk setup check", () => {
  it("normalises automated subjects", () => {
    expect(subjectKey("Re: [#12] Weekly digest – 3 Dec 2026")).toBe("weekly digest #");
  });

  it("reports totals, sources and repeated subjects — never one-off subjects", async () => {
    const r = await checkFreshdesk({ FRESHDESK_DOMAIN: "cds.freshdesk.com", FRESHDESK_API_KEY: KEY, FRESHDESK_API_URL: url }, NOW);
    expect(r).toMatchObject({
      configured: true,
      totals: { open: 6, pending: 1 },
      newest: { highestTicketId: 100, tickets: 7, bySource: { email: 6, chat: 1 }, unassigned: 6 },
      dashboardWindow: { capped: false, tickets: 7, byGroup: { Support: 7 } },
      groups: ["Support"],
    });
    const out = JSON.stringify(r);
    expect(out).toContain("weekly digest");
    expect(out).not.toContain("Private customer question");
    expect(out).not.toContain(KEY);
  });

  it("is off without settings", async () => {
    expect(await checkFreshdesk({}, NOW)).toEqual({ configured: false });
  });
});
