import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { accountBlockedResponse } from "@/lib/server/account-block";
import { getCurrentWorkspace } from "@/lib/services/workspace";
import { dismissFailedShot, readFailedShots } from "@/lib/server/grovshot-shot/failed-shots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GROVSHOT — the member's notices of shots that were not delivered (0187):
 *   GET   the list (own orders, last 30 days), with the retry price;
 *   POST  { runId, shot, attemptRunId } — dismiss that notice (the order,
 *         its images and its history stay).
 * A retry itself goes through /api/grovshot/runs/[id]/regenerate { retry: true }.
 */
async function context() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ ok: false, error: "unauthenticated" }, { status: 401 }) } as const;
  const paused = await accountBlockedResponse(supabase, user.id);
  if (paused) return { error: paused } as const;
  const workspace = await getCurrentWorkspace(supabase, user.id);
  if (!workspace) return { error: NextResponse.json({ ok: false, error: "no_workspace" }, { status: 400 }) } as const;
  return { supabase, workspaceId: workspace.id } as const;
}

export async function GET() {
  const c = await context();
  if ("error" in c) return c.error;
  const items = await readFailedShots(c.supabase, c.workspaceId);
  if (!items) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
  return NextResponse.json({ ok: true, items }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const c = await context();
  if ("error" in c) return c.error;
  let body: { runId?: unknown; shot?: unknown; attemptRunId?: unknown } = {};
  try { body = await request.json(); } catch { /* validated below */ }
  const ok = await dismissFailedShot(c.supabase, String(body.runId ?? ""), Number(body.shot), String(body.attemptRunId ?? ""));
  return NextResponse.json({ ok }, { status: ok ? 200 : 404 });
}
