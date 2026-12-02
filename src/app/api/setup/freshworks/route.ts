import { connection } from "next/server";
import { checkChat, checkCrm } from "@/server/freshworks/check";

/**
 * GET /api/setup/freshworks — one-off setup check for the Freshworks CRM and
 * Conversations (Freshchat) keys in Vercel. Shows field names, view/pipeline
 * names, counts and which API endpoints answer; never customer records,
 * emails or keys. Runs live on every request (not cached).
 */
export async function GET() {
  await connection();
  const [crm, conversations] = await Promise.all([checkCrm(), checkChat()]);
  return Response.json({ crm, conversations }, { headers: { "Cache-Control": "no-store" } });
}
