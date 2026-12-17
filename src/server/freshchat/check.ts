import "server-only";

import { getStore } from "../store";
import { freshchatConfigFromEnv } from "./index";

/**
 * Read-only look at why the YamaMi chat card is (not) showing, behind
 * GET /api/setup/freshchat: is a store connected, is a report job running and
 * how old is it, what does Freshchat say about each report (status, response
 * keys, whether a download link exists — never the link, rows or the key),
 * and how old the last snapshot is.
 */

type Env = Record<string, string | undefined>;

export async function checkFreshchat(env: Env = process.env, now = Date.now()) {
  const cfg = freshchatConfigFromEnv(env);
  if (!cfg) return { configured: false };
  const store = getStore(env);
  const out: Record<string, unknown> = { configured: true, host: new URL(cfg.baseUrl).host, store: store?.kind ?? "none", filter: cfg.filter };
  if (!store) return out;

  const job = await store.get<{ startedAt: number; ids: Record<string, string> }>("freshchat:job").catch((e) => ({ error: String(e) }));
  const snap = await store.get<{ fetchedAt: number; reports?: unknown }>("freshchat:snapshot:v2").catch(() => null);
  out.snapshot = snap ? { ageMinutes: Math.round((now - snap.fetchedAt) / 60_000), reports: snap.reports ?? null } : null;
  if (!job || "error" in job) {
    out.job = job ?? null;
    return out;
  }
  const reports: Record<string, unknown> = {};
  for (const [event, id] of Object.entries(job.ids ?? {})) {
    try {
      const res = await fetch(`${cfg.baseUrl}/v2/reports/raw/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${cfg.apiKey}`, Accept: "application/json" },
        cache: "no-store",
      });
      const text = await res.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      // Keys and statuses only: every link (signed download URLs!) is redacted at any depth.
      const shape = (v: unknown, depth = 0): unknown => {
        if (typeof v === "string") return /^https?:/i.test(v) || v.includes("X-Amz-") ? "<link>" : v.length > 40 ? `${v.slice(0, 40)}…` : v;
        if (Array.isArray(v)) return depth > 4 ? "[…]" : v.slice(0, 2).map((x) => shape(x, depth + 1));
        if (v && typeof v === "object") return depth > 4 ? "{…}" : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x, depth + 1)]));
        return v;
      };
      reports[event] = { http: res.status, body: body ? shape(body) : text.slice(0, 120) };
    } catch (e) {
      reports[event] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  out.job = { ageMinutes: Math.round((now - job.startedAt) / 60_000), reports };
  return out;
}
