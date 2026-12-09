import "server-only";

/**
 * Minimal read-only Freshworks CRM (Freshsales) client. Server-only.
 * Auth: "Authorization: Token token=<key>". Base: https://<domain>/crm/sales/api
 * Docs: https://developers.freshworks.com/crm/api/
 */
export type CrmRecord = Record<string, unknown> & { id: number; name?: string; custom_field?: Record<string, unknown> };
export type CrmEntity = "deals" | "sales_accounts";

export interface CrmView {
  id: number;
  name: string;
}
export interface CrmStage {
  id: number;
  name: string;
  deal_pipeline_id?: number;
  forecast_type?: string | null;
}
export interface CrmPipeline {
  id: number;
  name: string;
}

export function createCrmClient({ baseUrl, apiKey }: { baseUrl: string; apiKey: string }) {
  async function get<T>(path: string): Promise<T> {
    const res = await fetch(`${baseUrl}/api${path}`, { headers: { Authorization: `Token token=${apiKey}`, "Content-Type": "application/json" }, cache: "no-store" });
    if (!res.ok) throw new Error(`CRM ${path.split("?")[0]} → HTTP ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    async views(entity: CrmEntity): Promise<CrmView[]> {
      return (await get<{ filters?: CrmView[] }>(`/${entity}/filters`)).filters ?? [];
    },
    /** Every record in a view (≤ maxPages × 100), plus related accounts for deals. */
    async records(entity: CrmEntity, viewId: number, maxPages = 5): Promise<{ records: CrmRecord[]; accounts: CrmRecord[] }> {
      const records: CrmRecord[] = [];
      const accounts: CrmRecord[] = [];
      const include = entity === "deals" ? "&include=sales_account" : "";
      for (let page = 1; page <= maxPages; page++) {
        const r = await get<Record<string, unknown>>(`/${entity}/view/${viewId}?page=${page}&per_page=100&sort=updated_at&sort_type=desc${include}`);
        const batch = (r[entity] as CrmRecord[] | undefined) ?? [];
        records.push(...batch);
        accounts.push(...(((r.sales_accounts as CrmRecord[] | undefined) ?? [])));
        const total = Number((r.meta as { total_pages?: number } | undefined)?.total_pages ?? 1);
        if (batch.length < 100 || page >= total) break;
      }
      return { records, accounts };
    },
    async stages(): Promise<CrmStage[]> {
      return (await get<{ deal_stages?: CrmStage[] }>("/selector/deal_stages")).deal_stages ?? [];
    },
    async pipelines(): Promise<CrmPipeline[]> {
      return (await get<{ deal_pipelines?: CrmPipeline[] }>("/selector/deal_pipelines")).deal_pipelines ?? [];
    },
    async industries(): Promise<{ id: number; name: string }[]> {
      return (await get<{ industry_types?: { id: number; name: string }[] }>("/selector/industry_types")).industry_types ?? [];
    },
  };
}
