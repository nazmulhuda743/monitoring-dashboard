import "server-only";

/**
 * Minimal read-only Calendly API v2 client (https://api.calendly.com).
 * Auth: a Personal Access Token as a Bearer token. Scopes needed: read the
 * current user, read scheduled events and their invitees.
 */

export interface CalUser {
  uri: string;
  name: string;
  timezone?: string;
  current_organization?: string;
}

export interface CalLocation {
  type?: string;
  location?: string | null;
  join_url?: string | null;
}

export interface CalEvent {
  uri: string; // https://api.calendly.com/scheduled_events/<uuid>
  name: string;
  status: string; // active | canceled
  start_time: string;
  end_time: string;
  location?: CalLocation | null;
  invitees_counter?: { total: number; active: number; limit: number };
  created_at?: string;
}

export interface CalInvitee {
  name: string;
  email?: string;
  status: string;
  questions_and_answers?: { question: string; answer: string; position?: number }[];
  created_at?: string;
}

interface Page<T> {
  collection: T[];
  pagination?: { next_page?: string | null };
}

export function createCalendlyClient({ baseUrl, token }: { baseUrl: string; token: string }) {
  async function get<T>(pathOrUrl: string): Promise<T> {
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${baseUrl}${pathOrUrl}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    if (!res.ok) throw new Error(`Calendly ${new URL(url).pathname} → HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  async function all<T>(path: string, maxPages: number): Promise<T[]> {
    const out: T[] = [];
    let next: string | null | undefined = path;
    for (let i = 0; next && i < maxPages; i++) {
      const page: Page<T> = await get<Page<T>>(next);
      out.push(...page.collection);
      next = page.pagination?.next_page;
    }
    return out;
  }

  return {
    me: () => get<{ resource: CalUser }>("/users/me").then((r) => r.resource),
    /** Active events for a user that start between `from` and `to`. */
    events(userUri: string, from: Date, to: Date) {
      const q = new URLSearchParams({
        user: userUri,
        min_start_time: from.toISOString(),
        max_start_time: to.toISOString(),
        status: "active",
        sort: "start_time:asc",
        count: "100",
      });
      return all<CalEvent>(`/scheduled_events?${q}`, 3);
    },
    invitees(eventUri: string) {
      const uuid = eventUri.split("/").pop();
      return all<CalInvitee>(`/scheduled_events/${uuid}/invitees?count=100&status=active`, 1);
    },
  };
}
