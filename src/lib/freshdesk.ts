/**
 * Minimal read-only Freshdesk API v2 client. Server-side only: it reads the
 * API key from env vars, which are never sent to the browser.
 *
 * Env:
 *   FRESHDESK_DOMAIN   e.g. caribglobaldataservices.freshdesk.com
 *   FRESHDESK_API_KEY  the "Tickets" API key (Profile settings → View API key)
 */

export interface FdTicketStats {
  first_responded_at: string | null;
  resolved_at: string | null;
  closed_at: string | null;
}

export interface FdTicket {
  id: number;
  subject: string;
  status: number; // 2 open, 3 pending, 4 resolved, 5 closed, >5 custom
  priority: number;
  responder_id: number | null;
  group_id: number | null;
  company_id: number | null;
  created_at: string;
  updated_at: string;
  due_by: string | null;
  fr_due_by: string | null;
  stats?: FdTicketStats;
}

export interface FdAgent {
  id: number;
  contact: { name: string; job_title: string | null };
}

export interface FreshdeskConfig {
  domain: string;
  apiKey: string;
}

export function freshdeskConfig(): FreshdeskConfig | null {
  const domain = process.env.FRESHDESK_DOMAIN?.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const apiKey = process.env.FRESHDESK_API_KEY?.trim();
  if (!domain || !apiKey) return null;
  return { domain, apiKey };
}

async function get<T>(cfg: FreshdeskConfig, path: string): Promise<T> {
  const res = await fetch(`https://${cfg.domain}/api/v2${path}`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${cfg.apiKey}:X`).toString("base64")}`,
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`Freshdesk ${path.split("?")[0]} → HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

/** All tickets updated since `since`, with response/resolution stats. */
export async function listTicketsSince(cfg: FreshdeskConfig, since: Date, maxPages = 10): Promise<FdTicket[]> {
  const out: FdTicket[] = [];
  const updatedSince = encodeURIComponent(since.toISOString().replace(/\.\d{3}Z$/, "Z"));
  for (let page = 1; page <= maxPages; page++) {
    const batch = await get<FdTicket[]>(cfg, `/tickets?updated_since=${updatedSince}&include=stats&per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

export async function listAgents(cfg: FreshdeskConfig): Promise<FdAgent[]> {
  const out: FdAgent[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await get<FdAgent[]>(cfg, `/agents?per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}
