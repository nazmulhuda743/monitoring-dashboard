#!/usr/bin/env node
/**
 * Prints how the Freshworks CRM is set up — field names/types for accounts and
 * deals, plus deal pipelines and stages — so the Key clients integration can
 * use the right fields. It prints NO customer records and NO keys, so the
 * output is safe to share.
 *
 *   node scripts/crm-fields.mjs
 *
 * Reads FRESHWORKS_CRM_DOMAIN and FRESHWORKS_CRM_API_KEY from .env.local.
 */
import { readFileSync } from "node:fs";

function loadEnvLocal() {
  try {
    for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no .env.local: fall back to real env vars */
  }
}
loadEnvLocal();

const domain = (process.env.FRESHWORKS_CRM_DOMAIN || "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
const key = (process.env.FRESHWORKS_CRM_API_KEY || "").trim();
if (!domain || !key) {
  console.error("Add FRESHWORKS_CRM_DOMAIN and FRESHWORKS_CRM_API_KEY to .env.local first (see .env.example).");
  process.exit(1);
}

const base = `https://${domain}/crm/sales/api`;
async function get(path) {
  const res = await fetch(base + path, { headers: { Authorization: `Token token=${key}`, "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  return res.json();
}

function printFields(title, fields) {
  console.log(`\n== ${title} (${fields.length}) ==`);
  for (const f of fields) {
    const choices = Array.isArray(f.choices) && f.choices.length ? `  [${f.choices.map((c) => c.value).slice(0, 12).join(" | ")}${f.choices.length > 12 ? " | …" : ""}]` : "";
    console.log(`- ${f.label}  (name: ${f.name}, type: ${f.type})${choices}`);
  }
}

const steps = [
  ["Account fields", async () => printFields("Account fields", (await get("/settings/sales_accounts/fields")).fields ?? [])],
  ["Deal fields", async () => printFields("Deal fields", (await get("/settings/deals/fields")).fields ?? [])],
  ["Deal pipelines", async () => {
    const pipes = (await get("/selector/deal_pipelines")).deal_pipelines ?? [];
    const stages = (await get("/selector/deal_stages")).deal_stages ?? [];
    console.log(`\n== Deal pipelines and stages ==`);
    for (const p of pipes) {
      console.log(`- ${p.name}`);
      for (const s of stages.filter((x) => x.deal_pipeline_id === p.id)) console.log(`    · ${s.name}${s.forecast_type ? ` (${s.forecast_type})` : ""}`);
    }
    if (!pipes.length) for (const s of stages) console.log(`    · ${s.name}`);
  }],
];

console.log(`Freshworks CRM setup for ${domain}`);
let failed = 0;
for (const [name, run] of steps) {
  try {
    await run();
  } catch (e) {
    failed++;
    console.log(`\n== ${name}: could not read (${e.message}${e.cause?.code ? `: ${e.cause.code}` : ""}) ==`);
  }
}
if (failed === steps.length) {
  console.log("\nNothing could be read. HTTP 401 = wrong key; 404 = wrong domain (try the address you see in the browser when the CRM is open).");
  process.exit(1);
}
