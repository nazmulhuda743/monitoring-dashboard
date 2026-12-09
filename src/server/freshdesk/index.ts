import "server-only";

import type { Check, Need, SupportTeam } from "@/data/types";
import { type AutomatedMail, buildSupportTeam, isFlooded, mapEscalationNeeds, mapFloodNeed, pickEscalations, splitAutomated } from "./adapt";
import { createFreshdeskClient } from "./api";

/**
 * Settings, all from environment variables (Vercel → Settings → Environment
 * Variables, or .env.local). Both the domain and the key are required.
 */
export interface FreshdeskConfig {
  /** FRESHDESK_DOMAIN — e.g. caribglobaldataservices.freshdesk.com */
  domain: string;
  /** FRESHDESK_API_KEY — Freshdesk → profile picture → Profile settings → View API key. */
  apiKey: string;
  /** FRESHDESK_API_URL — only for tests (fake Freshdesk); overrides https://<domain>. */
  baseUrl: string;
}

export function freshdeskConfigFromEnv(env: Record<string, string | undefined> = process.env): FreshdeskConfig | null {
  const domain = env.FRESHDESK_DOMAIN?.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const apiKey = env.FRESHDESK_API_KEY?.trim();
  if (!domain || !apiKey) return null;
  return { domain, apiKey, baseUrl: env.FRESHDESK_API_URL?.trim().replace(/\/$/, "") || `https://${domain}` };
}

export interface FreshdeskBrief {
  /** The "CDS support" card in section 07. */
  team: SupportTeam;
  /** The "Freshdesk · CDS" card in section 09. */
  check: Check;
  /** Tickets going wrong, for "What needs you today". */
  needs: Need[];
  /** Automated mail left out of the numbers. */
  automated: AutomatedMail;
}

const DAY = 86_400_000;

export async function loadFreshdesk(cfg: FreshdeskConfig, now: number): Promise<FreshdeskBrief> {
  const fd = createFreshdeskClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
  // 30 days of updates covers this week's metrics and almost every open ticket.
  const [all, agents] = await Promise.all([fd.ticketsUpdatedSince(new Date(now - 30 * DAY)), fd.agents()]);
  // Machine-sent mail (e.g. a broken Zapier zap mailing the support inbox) is
  // counted separately so it can't drown out the customers.
  const { real: tickets, automated } = splitAutomated(all, now);
  const { team, check } = buildSupportTeam({ label: "CDS support", tickets, agents, now, automated });

  // Company names only for the few escalated tickets (≤3 extra calls).
  const picked = pickEscalations(tickets, now);
  const ids = [...new Set(picked.map((e) => e.t.company_id).filter((id): id is number => id != null))];
  const companies = new Map<number, string>();
  await Promise.all(
    ids.map(async (id) => {
      try {
        companies.set(id, (await fd.company(id)).name);
      } catch {
        /* the name is optional; the ticket still shows */
      }
    }),
  );
  const needs = mapEscalationNeeds(picked, { agents, companies, now, ticketUrl: (id) => `https://${cfg.domain}/a/tickets/${id}` });
  if (isFlooded(automated)) needs.unshift(mapFloodNeed(automated, `https://${cfg.domain}/a/tickets/filters/all_tickets`));
  return { team, check, needs, automated };
}
