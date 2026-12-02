import "server-only";

/**
 * Read-only "what does this account look like?" checks for the Freshworks CRM
 * (Key clients) and Freshchat / Conversations (chat support), used before
 * building those integrations. They report field names, view/pipeline names,
 * counts and which endpoints answer — never customer records, emails or keys —
 * so the output is safe to paste into a chat.
 */

type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;

const host = (v?: string) => (v ?? "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

export function crmConfigFromEnv(env: Env = process.env) {
  const domain = host(env.FRESHWORKS_CRM_DOMAIN);
  const apiKey = env.FRESHWORKS_CRM_API_KEY?.trim();
  if (!domain || !apiKey) return null;
  return { domain, apiKey, baseUrl: (env.FRESHWORKS_CRM_API_URL?.trim() || `https://${domain}/crm/sales`).replace(/\/$/, "") };
}

export function chatConfigFromEnv(env: Env = process.env) {
  const raw = env.FRESHCHAT_API_URL?.trim();
  const apiKey = env.FRESHCHAT_API_KEY?.trim();
  if (!raw || !apiKey) return null;
  // Accept "https://x.freshchat.com", ".../v2" or ".../v2/".
  const baseUrl = (raw.startsWith("http") ? raw : `https://${raw}`).replace(/\/+$/, "").replace(/\/v2$/, "");
  return { apiKey, baseUrl };
}

type Getter = (path: string) => Promise<Json>;

function getter(baseUrl: string, auth: string): Getter {
  return async (path) => {
    const res = await fetch(baseUrl + path, { headers: { Authorization: auth, "Content-Type": "application/json" }, cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as Json;
  };
}

/** Runs each step, keeping going on errors; errors become "HTTP 401" etc. */
async function steps(list: [string, () => Promise<unknown>][]) {
  const out: Json = {};
  for (const [name, run] of list) {
    try {
      out[name] = await run();
    } catch (e) {
      const err = e as Error & { cause?: { code?: string } };
      out[name] = { error: `${err.message}${err.cause?.code ? ` (${err.cause.code})` : ""}` };
    }
  }
  return out;
}

const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const tally = (xs: Json[], key: string) =>
  xs.reduce<Record<string, number>>((m, x) => {
    const k = String(x[key] ?? "–");
    m[k] = (m[k] ?? 0) + 1;
    return m;
  }, {});
/** Field names of a record (and of its custom_field object), not values. */
const shape = (r?: Json) =>
  r ? { keys: Object.keys(r).sort(), customFields: r.custom_field && typeof r.custom_field === "object" ? Object.keys(r.custom_field as Json).sort() : [] } : null;
const fieldList = (fields: Json[]) => fields.map((f) => `${f.label} (name: ${f.name}, type: ${f.type})`);

export async function checkCrm(env: Env = process.env) {
  const cfg = crmConfigFromEnv(env);
  if (!cfg) return { configured: false, needs: "FRESHWORKS_CRM_DOMAIN and FRESHWORKS_CRM_API_KEY" };
  const get = getter(`${cfg.baseUrl}/api`, `Token token=${cfg.apiKey}`);

  /** Views of an entity, with the record count and record shape of the first view. */
  const views = async (entity: "sales_accounts" | "deals") => {
    const filters = arr((await get(`/${entity}/filters`)).filters);
    const first = filters.find((f) => /all/i.test(String(f.name))) ?? filters[0];
    let sample: Json | null = null;
    if (first) {
      const page = await get(`/${entity}/view/${first.id}?page=1&per_page=1`);
      sample = { view: first.name, total: (page.meta as Json | undefined)?.total ?? null, record: shape(arr(page[entity])[0]) };
    }
    return { views: filters.map((f) => f.name), sample };
  };

  return {
    configured: true,
    domain: cfg.domain,
    ...(await steps([
      ["accountFields", async () => fieldList(arr((await get("/settings/sales_accounts/fields")).fields))],
      ["dealFields", async () => fieldList(arr((await get("/settings/deals/fields")).fields))],
      [
        "dealPipelines",
        async () => {
          const pipes = arr((await get("/selector/deal_pipelines")).deal_pipelines);
          const stages = arr((await get("/selector/deal_stages")).deal_stages);
          const of = (id: unknown) => stages.filter((s) => s.deal_pipeline_id === id).map((s) => `${s.name}${s.forecast_type ? ` (${s.forecast_type})` : ""}`);
          return pipes.length ? pipes.map((p) => ({ pipeline: p.name, stages: of(p.id) })) : [{ pipeline: "(default)", stages: stages.map((s) => s.name) }];
        },
      ],
      ["accounts", () => views("sales_accounts")],
      ["deals", () => views("deals")],
    ])),
  };
}

export async function checkChat(env: Env = process.env, now = Date.now()) {
  const cfg = chatConfigFromEnv(env);
  if (!cfg) return { configured: false, needs: "FRESHCHAT_API_URL and FRESHCHAT_API_KEY" };
  const get = getter(`${cfg.baseUrl}/v2`, `Bearer ${cfg.apiKey}`);
  const day = 86_400_000;
  const from = new Date(now - 7 * day).toISOString();
  const to = new Date(now).toISOString();

  /** Try metric endpoints; report which answer and their (aggregate) values. */
  const metric = async (path: string) => {
    try {
      return { ok: true, value: await get(path) };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  };

  return {
    configured: true,
    host: host(cfg.baseUrl),
    ...(await steps([
      [
        "agents",
        async () => {
          const r = await get("/agents?items_per_page=100&page=1");
          const agents = arr(r.agents);
          return { count: agents.length, pagination: r.pagination ?? null, availability: tally(agents, "availability_status"), roles: tally(agents, "role_id"), record: shape(agents[0]) };
        },
      ],
      ["groups", async () => arr((await get("/groups?items_per_page=100&page=1")).groups).map((g) => g.name)],
      ["channels", async () => arr((await get("/channels?items_per_page=100&page=1")).channels).map((c) => c.name)],
      [
        "metrics",
        async () => ({
          instantOpen: await metric("/metrics/instant?metric=conversation_metrics.open"),
          instantUnassigned: await metric("/metrics/instant?metric=conversation_metrics.unassigned"),
          historicalCreated: await metric(`/metrics/historical?metric=conversation_metrics.created&start=${from}&end=${to}&interval=1d`),
          historicalFirstResponse: await metric(`/metrics/historical?metric=conversation_metrics.first_response_time&start=${from}&end=${to}&interval=1d`),
        }),
      ],
    ])),
  };
}
