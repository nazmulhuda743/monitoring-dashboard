import "server-only";

import type { Client } from "@/data/types";
import { mapClients, runwayAxisFor, type TicketCounts } from "./adapt";
import { createCrmClient, type CrmEntity, type CrmRecord } from "./api";

/**
 * Freshworks CRM → section 04 "Key clients" (renewals in the next 60 days).
 * Environment variables:
 *
 * - FRESHWORKS_CRM_DOMAIN, FRESHWORKS_CRM_API_KEY (required).
 * - CRM_RENEWALS_FROM: "accounts" (default; the account's renewal_date) or
 *   "deals" (open deals, renewal = expected close).
 * - CRM_RENEWAL_FIELD: date field with the renewal date (accounts: renewal_date; deals: expected_close).
 * - CRM_VALUE_FIELD: contract value field (accounts: won_deals_amount; deals: amount).
 * - CRM_VIEW: name of the CRM view to read (default: open deals / all accounts).
 * - CRM_PIPELINE: only deals in pipelines whose name contains this (e.g. Renewals).
 * Run /api/setup/freshworks to see the field and view names.
 */
export interface CrmConfig {
  domain: string;
  apiKey: string;
  baseUrl: string;
  entity: CrmEntity;
  renewalField: string;
  valueField: string;
  view?: string;
  pipeline?: string;
}

export function crmClientsConfigFromEnv(env: Record<string, string | undefined> = process.env): CrmConfig | null {
  const domain = (env.FRESHWORKS_CRM_DOMAIN ?? "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const apiKey = env.FRESHWORKS_CRM_API_KEY?.trim();
  if (!domain || !apiKey) return null;
  // CDS keeps renewal dates on accounts (renewal_date) and has no deals yet.
  const entity: CrmEntity = /^deals?$/i.test(env.CRM_RENEWALS_FROM?.trim() ?? "") ? "deals" : "sales_accounts";
  return {
    domain,
    apiKey,
    baseUrl: (env.FRESHWORKS_CRM_API_URL?.trim() || `https://${domain}/crm/sales`).replace(/\/$/, ""),
    entity,
    renewalField: env.CRM_RENEWAL_FIELD?.trim() || (entity === "deals" ? "expected_close" : "renewal_date"),
    valueField: env.CRM_VALUE_FIELD?.trim() || (entity === "deals" ? "amount" : "won_deals_amount"),
    view: env.CRM_VIEW?.trim() || undefined,
    pipeline: env.CRM_PIPELINE?.trim().toLowerCase() || undefined,
  };
}

export interface CrmBrief {
  clients: Client[];
  axis: { t: string; left: number; tx: string }[];
}

export async function loadCrmClients(cfg: CrmConfig, tickets: Record<string, TicketCounts>, now: number): Promise<CrmBrief> {
  if (!cfg.renewalField) throw new Error("CRM: set CRM_RENEWAL_FIELD (the account field with the renewal date)");
  const crm = createCrmClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
  const views = await crm.views(cfg.entity);
  const want = cfg.view?.toLowerCase();
  const view =
    (want && views.find((v) => v.name.toLowerCase() === want)) ||
    (want && views.find((v) => v.name.toLowerCase().includes(want))) ||
    (!want && cfg.entity === "deals" && views.find((v) => /open/i.test(v.name))) ||
    (!want && views.find((v) => /^all/i.test(v.name))) ||
    (!want && views[0]);
  if (!view) throw new Error(`CRM: no view named “${cfg.view}”`);

  const [{ records, accounts }, industries] = await Promise.all([
    crm.records(cfg.entity, view.id),
    crm.industries().catch(() => []),
  ]);
  let keep: CrmRecord[] = records;
  if (cfg.entity === "deals") {
    const [stages, pipelines] = await Promise.all([crm.stages().catch(() => []), crm.pipelines().catch(() => [])]);
    const closed = new Set(stages.filter((s) => /won|lost|closed/i.test(`${s.forecast_type ?? ""} ${s.name}`)).map((s) => s.id));
    const pipeIds = cfg.pipeline ? new Set(pipelines.filter((p) => p.name.toLowerCase().includes(cfg.pipeline!)).map((p) => p.id)) : null;
    keep = records.filter(
      (r) => !closed.has(r.deal_stage_id as number) && (!pipeIds || pipeIds.has(r.deal_pipeline_id as number)),
    );
  }
  const clients = mapClients({
    records: keep,
    accounts: new Map(accounts.map((a) => [a.id, a])),
    industries: new Map(industries.map((i) => [i.id, i.name])),
    renewalField: cfg.renewalField,
    valueField: cfg.valueField,
    tickets,
    now,
  });
  return { clients, axis: runwayAxisFor(now) };
}
