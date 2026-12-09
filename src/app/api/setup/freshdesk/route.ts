import { connection } from "next/server";
import { checkFreshdesk } from "@/server/freshdesk/check";

/**
 * GET /api/setup/freshdesk — read-only look at the Freshdesk account behind
 * the support section: whole-account totals by status, where recent tickets
 * come from, unassigned counts and repeated (automated) subjects. Counts
 * only; no ticket bodies, emails, names or keys. Not cached.
 */
export async function GET() {
  await connection();
  return Response.json(await checkFreshdesk(), { headers: { "Cache-Control": "no-store" } });
}
