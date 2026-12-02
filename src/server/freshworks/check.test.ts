import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chatConfigFromEnv, checkChat, checkCrm } from "./check";

const CRM_KEY = "crm_test";
const CHAT_KEY = "chat_test";
let server: Server;
let url = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const u = new URL(req.url ?? "/", "http://x");
    const p = u.pathname;
    if (p.startsWith("/crm/sales/api/")) {
      if (req.headers.authorization !== `Token token=${CRM_KEY}`) return send(401, {});
      const r = p.slice("/crm/sales/api".length);
      if (r === "/settings/sales_accounts/fields") return send(200, { fields: [{ label: "Name", name: "name", type: "text" }, { label: "Renewal date", name: "cf_renewal_date", type: "date" }] });
      if (r === "/settings/deals/fields") return send(200, { fields: [{ label: "Deal value", name: "amount", type: "number" }] });
      if (r === "/selector/deal_pipelines") return send(200, { deal_pipelines: [{ id: 1, name: "Renewals" }] });
      if (r === "/selector/deal_stages") return send(200, { deal_stages: [{ id: 9, name: "Won", deal_pipeline_id: 1, forecast_type: "Closed Won" }] });
      if (r === "/sales_accounts/filters") return send(200, { filters: [{ id: 5, name: "My accounts" }, { id: 6, name: "All Accounts" }] });
      if (r === "/sales_accounts/view/6") return send(200, { sales_accounts: [{ id: 1, name: "Caribbean Telecom", annual_revenue: 900000, custom_field: { cf_renewal_date: "2026-12-20" } }], meta: { total: 42 } });
      if (r === "/deals/filters") return send(500, {});
      return send(404, {});
    }
    if (p.startsWith("/v2/")) {
      if (req.headers.authorization !== `Bearer ${CHAT_KEY}`) return send(401, {});
      if (p === "/v2/agents") return send(200, { agents: [{ id: "a1", first_name: "Kevin", email: "kevin@cds.cw", availability_status: "AVAILABLE" }], pagination: { total_items: 1 } });
      if (p === "/v2/groups") return send(200, { groups: [{ id: "g1", name: "CDS support" }] });
      if (p === "/v2/channels") return send(200, { channels: [{ id: "c1", name: "WhatsApp" }] });
      if (p === "/v2/metrics/instant") return send(200, { metric: u.searchParams.get("metric"), value: 3 });
      return send(404, {});
    }
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
afterAll(() => server.close());

describe("Freshworks setup check", () => {
  it("CRM: field names, pipelines, views, counts and record shape — no record values", async () => {
    const r = await checkCrm({ FRESHWORKS_CRM_DOMAIN: "https://cds.myfreshworks.com/crm", FRESHWORKS_CRM_API_KEY: CRM_KEY, FRESHWORKS_CRM_API_URL: `${url}/crm/sales` });
    expect(r).toMatchObject({
      configured: true,
      domain: "cds.myfreshworks.com",
      accountFields: ["Name (name: name, type: text)", "Renewal date (name: cf_renewal_date, type: date)"],
      dealPipelines: [{ pipeline: "Renewals", stages: ["Won (Closed Won)"] }],
      accounts: { views: ["My accounts", "All Accounts"], sample: { view: "All Accounts", total: 42, record: { keys: ["annual_revenue", "custom_field", "id", "name"], customFields: ["cf_renewal_date"] } } },
      deals: { error: "HTTP 500" },
    });
    expect(JSON.stringify(r)).not.toMatch(/Caribbean Telecom|900000|2026-12-20|crm_test/);
  });

  it("Conversations: agent count/status, groups, channels and which metrics answer — no emails", async () => {
    const r = await checkChat({ FRESHCHAT_API_URL: `${url}/v2/`, FRESHCHAT_API_KEY: CHAT_KEY });
    expect(r).toMatchObject({
      configured: true,
      agents: { count: 1, availability: { AVAILABLE: 1 } },
      groups: ["CDS support"],
      channels: ["WhatsApp"],
      metrics: { instantOpen: { ok: true }, historicalCreated: { ok: false, error: "HTTP 404" } },
    });
    expect(JSON.stringify(r)).not.toMatch(/kevin@cds\.cw|Kevin|chat_test/);
  });

  it("says what is missing when not configured, and accepts the chat URL with or without /v2", async () => {
    expect(await checkCrm({})).toEqual({ configured: false, needs: "FRESHWORKS_CRM_DOMAIN and FRESHWORKS_CRM_API_KEY" });
    expect(await checkChat({})).toEqual({ configured: false, needs: "FRESHCHAT_API_URL and FRESHCHAT_API_KEY" });
    expect(chatConfigFromEnv({ FRESHCHAT_API_URL: "cds-123.freshchat.com", FRESHCHAT_API_KEY: "k" })?.baseUrl).toBe("https://cds-123.freshchat.com");
  });
});
