import "server-only";

/**
 * Minimal read-only Freshdesk API v2 client. Server-only: the API key must
 * never reach the browser. Docs: https://developers.freshdesk.com/api/
 * Auth is HTTP Basic with the API key as username and "X" as password.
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
  /** Resolution SLA breached (Freshdesk escalated it). */
  is_escalated?: boolean;
  /** First-response SLA breached. */
  fr_escalated?: boolean;
  stats?: FdTicketStats;
}

export interface FdCompany {
  id: number;
  name: string;
}

export interface FdAgent {
  id: number;
  contact: { name: string; job_title: string | null };
}

export function createFreshdeskClient({ baseUrl, apiKey }: { baseUrl: string; apiKey: string }) {
  const auth = `Basic ${Buffer.from(`${apiKey}:X`).toString("base64")}`;

  async function get<T>(path: string): Promise<T> {
    const res = await fetch(`${baseUrl}/api/v2${path}`, { headers: { Authorization: auth, "Content-Type": "application/json" } });
    if (!res.ok) throw new Error(`Freshdesk ${path.split("?")[0]} → HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  async function paged<T>(path: string, maxPages: number): Promise<T[]> {
    const out: T[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= maxPages; page++) {
      const batch = await get<T[]>(`${path}${sep}per_page=100&page=${page}`);
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out;
  }

  return {
    /** Tickets updated since `since` (any status), with reply/resolve stats. */
    ticketsUpdatedSince(since: Date, maxPages = 10) {
      const iso = since.toISOString().replace(/\.\d{3}Z$/, "Z");
      return paged<FdTicket>(`/tickets?updated_since=${encodeURIComponent(iso)}&include=stats`, maxPages);
    },
    agents() {
      return paged<FdAgent>("/agents", 5);
    },
    company(id: number) {
      return get<FdCompany>(`/companies/${id}`);
    },
  };
}
