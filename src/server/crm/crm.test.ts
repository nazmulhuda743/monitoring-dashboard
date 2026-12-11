import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildBrief } from "../brief";
import { mapClients, normName, runwayAxisFor } from "./adapt";
import type { CrmRecord } from "./api";

// Wednesday 2 Dec 2026, 10:00 in Curaçao (UTC−4).
const NOW = Date.parse("2026-12-02T14:00:00Z");

const ACCOUNTS: CrmRecord[] = [
  { id: 10, name: "Caribbean Telecom N.V.", industry_type_id: 1, last_contacted: "2026-11-30T10:00:00Z" },
  { id: 11, name: "Isla Seguros", industry_type_id: 2, last_contacted: "2026-10-01T10:00:00Z" },
  { id: 12, name: "Grupo Altamar", industry_type_id: 3 },
];
const DEALS: CrmRecord[] = [
  { id: 1, name: "CT renewal 2027", sales_account_id: 10, amount: "180000.0", expected_close: "2026-12-24", deal_stage_id: 1, deal_pipeline_id: 100 },
  { id: 2, name: "Isla renewal", sales_account_id: 11, amount: 130000, expected_close: "2027-01-20", deal_stage_id: 1, deal_pipeline_id: 100 },
  { id: 3, name: "Altamar (won)", sales_account_id: 12, amount: 95000, expected_close: "2026-12-20", deal_stage_id: 9, deal_pipeline_id: 100 },
  { id: 4, name: "Too far", sales_account_id: 12, amount: 1, expected_close: "2027-03-01", deal_stage_id: 1, deal_pipeline_id: 100 },
  { id: 5, name: "Past", sales_account_id: 12, amount: 1, expected_close: "2026-11-01", deal_stage_id: 1, deal_pipeline_id: 100 },
  { id: 6, name: "New logo", sales_account_id: 12, amount: 5000, expected_close: "2026-12-10", deal_stage_id: 1, deal_pipeline_id: 200 },
];
const TICKETS = { "caribbean telecom": { open: 5, overdue: 2 } };

describe("mapClients", () => {
  const clients = mapClients({
    records: DEALS.filter((d) => d.id !== 3 && d.id !== 6),
    accounts: new Map(ACCOUNTS.map((a) => [a.id, a])),
    industries: new Map([[1, "Telecom"], [2, "Insurance"]]),
    renewalField: "expected_close",
    valueField: "amount",
    tickets: TICKETS,
    now: NOW,
  });

  it("keeps renewals in the next 60 days, soonest first, with health from Freshdesk and last contact", () => {
    expect(clients).toEqual([
      {
        name: "Caribbean Telecom N.V.", sector: "Telecom", value: "$180k", valueK: 180, date: "Dec 24", daysOut: 22, h: "risk",
        signal: "2 overdue tickets in Freshdesk, 5 open. Last contact 2 days ago.",
        move: "Call them before the renewal, and get the overdue tickets closed first.",
        runway: { top: true, anchor: "c" },
      },
      {
        name: "Isla Seguros", sector: "Insurance", value: "$130k", valueK: 130, date: "Jan 20", daysOut: 49, h: "watch",
        signal: "No open tickets in Freshdesk. Last contact 62 days ago.",
        move: "Nobody has talked to them in a month. Book a short check-in.",
        runway: { top: false, anchor: "c" },
      },
    ]);
  });

  it("reads custom fields and normalises names", () => {
    const [c] = mapClients({
      records: [{ id: 1, name: "Banco del Sur", custom_field: { cf_renewal_date: "2026-12-12", cf_contract_value: 2_400_000 } }],
      accounts: new Map(), industries: new Map(), renewalField: "cf_renewal_date", valueField: "cf_contract_value", tickets: {}, now: NOW,
    });
    expect([c.value, c.daysOut, c.h, c.move]).toEqual(["$2.4M", 10, "ok", "Confirm the renewal this week."]);
    expect(normName("Caribbean Telecom N.V.")).toBe("caribbean telecom");
  });

  it("labels the runway axis from today", () => {
    expect(runwayAxisFor(NOW).map((a) => a.t)).toEqual(["Today", "Dec 17", "Jan 1", "Jan 16", "Jan 31"]);
  });
});

// ---- end to end against a fake CRM ----
let server: Server;
let url = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (s: number, b: unknown) => {
      res.writeHead(s, { "Content-Type": "application/json" });
      res.end(JSON.stringify(b));
    };
    if (req.headers.authorization !== "Token token=crm_test") return send(401, {});
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/crm/sales/api/sales_accounts/filters") return send(200, { filters: [{ id: 5, name: "My Accounts" }, { id: 7, name: "All Accounts" }] });
    if (u.pathname === "/crm/sales/api/sales_accounts/view/7")
      return send(200, { sales_accounts: [{ ...ACCOUNTS[0], renewal_date: "2026-12-24", won_deals_amount: 0 }, { ...ACCOUNTS[2], renewal_date: null }], meta: { total_pages: 1 } });
    if (u.pathname === "/crm/sales/api/deals/filters") return send(200, { filters: [{ id: 1, name: "All Deals" }, { id: 2, name: "Open Deals" }] });
    if (u.pathname === "/crm/sales/api/deals/view/2")
      return send(200, { deals: DEALS, sales_accounts: ACCOUNTS, meta: { total_pages: 1 } });
    if (u.pathname === "/crm/sales/api/selector/deal_stages")
      return send(200, { deal_stages: [{ id: 1, name: "Negotiation", forecast_type: "Open" }, { id: 9, name: "Won", forecast_type: "Won" }] });
    if (u.pathname === "/crm/sales/api/selector/deal_pipelines") return send(200, { deal_pipelines: [{ id: 100, name: "Renewals" }, { id: 200, name: "New business" }] });
    if (u.pathname === "/crm/sales/api/selector/industry_types") return send(200, { industry_types: [{ id: 1, name: "Telecom" }, { id: 2, name: "Insurance" }] });
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(() => server.close());

const env = (key = "crm_test") => ({
  FRESHWORKS_CRM_DOMAIN: "caribglobaldataservices.myfreshworks.com",
  FRESHWORKS_CRM_API_KEY: key,
  FRESHWORKS_CRM_API_URL: `${url}/crm/sales`,
  CRM_RENEWALS_FROM: "deals",
  CRM_PIPELINE: "renewal",
});

describe("buildBrief with the CRM", () => {
  it("fills Key clients from open renewal deals", async () => {
    const d = await buildBrief(NOW, env());
    expect(d.offline.clients).toBeUndefined();
    expect(d.clients.map((c) => [c.name, c.daysOut, c.h])).toEqual([
      ["Caribbean Telecom N.V.", 22, "ok"], // no Freshdesk connected in this test → no ticket signal
      ["Isla Seguros", 49, "watch"],
    ]);
    expect(d.clientsAxis?.[0].t).toBe("Today");
    expect(d.sources.find((s) => s.name === "CRM")).toEqual({ name: "CRM", t: "10:00", state: "live" });
  });

  it("on a wrong key shows “couldn’t reach the CRM”", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await buildBrief(NOW, env("nope"));
    expect(d.clients).toEqual([]);
    expect(d.offline.clients).toBe("Couldn’t reach the CRM just now. Trying again in a few minutes.");
    err.mockRestore();
  });

  it("by default reads renewal_date from All Accounts", async () => {
    const { CRM_RENEWALS_FROM: _f, CRM_PIPELINE: _p, ...rest } = env();
    const d = await buildBrief(NOW, rest);
    expect(d.clients.map((c) => [c.name, c.sector, c.value, c.daysOut, c.h])).toEqual([["Caribbean Telecom N.V.", "Telecom", "–", 22, "ok"]]);
  });
});
