import { NextResponse } from "next/server";
import { dispatchToken } from "@/lib/server/server-token";
import { bearerToken, secretMatches } from "@/lib/server/cron-auth";
import { flushMetaOutbox } from "@/lib/server/meta/capi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * META OUTBOX — THE SCHEDULED DRAIN (0194). pg_cron runs meta_cron_tick()
 * every 5 minutes; it does the housekeeping in SQL and wakes this route only
 * when an event is due. Same credential rule as /api/cron/reserves: the
 * server's dispatch token or CRON_SECRET, POST only. The reply is counts and
 * a code — never an event, an id or a key.
 */
export async function POST(request: Request) {
  const cronSecret = process.env.CRON_SECRET?.trim() ?? "";
  const serverToken = dispatchToken();
  const presented = bearerToken(request.headers.get("authorization"));
  const ok = (cronSecret && secretMatches(presented, cronSecret)) || (serverToken && secretMatches(presented, serverToken));
  if (!ok) return NextResponse.json({ ok: false, reason: "unauthorized" }, { status: 401 });
  const run = await flushMetaOutbox();
  return NextResponse.json({ ok: true, ran: run.ran, sent: run.sent, failed: run.failed, reason: run.reason ?? null });
}
