import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { enforceLoginSecurity } from "@/lib/server/login-security";
import { ADMIN_GEN_UUID, adminGate, fileTokenKey, loadAdminGeneration } from "@/lib/server/admin-generation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

/**
 * ADMIN-ONLY: the details of one generation job for the Generacje inspector
 * (V4.05). The role is re-checked here on every call — the admin layout
 * guards pages only, and this URL is guessable. Each open is recorded in the
 * activity log (metadata only: no prompt, no path, no picture).
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const gate = await adminGate(supabase, enforceLoginSecurity);
  if (!gate.ok) return NextResponse.json({ ok: false, error: gate.error }, { status: gate.status, headers: NO_STORE });

  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!ADMIN_GEN_UUID.test(id)) return NextResponse.json({ ok: false, error: "invalid" }, { status: 400, headers: NO_STORE });

  const key = fileTokenKey();
  if (!key) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503, headers: NO_STORE });

  const loaded = await loadAdminGeneration(supabase, id, gate.userId, key, Math.floor(Date.now() / 1000));
  if (!loaded) return NextResponse.json({ ok: false, error: "not_found" }, { status: 404, headers: NO_STORE });

  await supabase.rpc("log_activity", {
    p_workspace_id: loaded.workspaceId,
    p_action: "admin.generation_viewed",
    p_entity_type: "generation_job",
    p_entity_id: id,
    p_metadata: { surface: "admin_inspector", tool: loaded.details.tool },
    ...(loaded.ownerId ? { p_on_behalf_of: loaded.ownerId } : {}),
  });

  return NextResponse.json({ ok: true, details: loaded.details }, { headers: NO_STORE });
}
