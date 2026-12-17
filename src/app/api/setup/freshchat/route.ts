import { connection } from "next/server";
import { checkFreshchat } from "@/server/freshchat/check";

/**
 * GET /api/setup/freshchat — why the YamaMi chat card is (not) showing: store,
 * report job age and Freshchat's status for each report. No rows, links or keys.
 */
export async function GET() {
  await connection();
  return Response.json(await checkFreshchat(), { headers: { "Cache-Control": "no-store" } });
}
