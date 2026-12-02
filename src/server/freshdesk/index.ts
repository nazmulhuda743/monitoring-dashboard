import "server-only";

import type { Check, SupportTeam } from "@/data/types";
import { buildSupportTeam } from "./adapt";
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
}

const DAY = 86_400_000;

export async function loadFreshdesk(cfg: FreshdeskConfig, now: number): Promise<FreshdeskBrief> {
  const fd = createFreshdeskClient({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
  // 30 days of updates covers this week's metrics and almost every open ticket.
  const [tickets, agents] = await Promise.all([fd.ticketsUpdatedSince(new Date(now - 30 * DAY)), fd.agents()]);
  const { team, check } = buildSupportTeam({ label: "CDS support", tickets, agents, now });
  return { team, check };
}
