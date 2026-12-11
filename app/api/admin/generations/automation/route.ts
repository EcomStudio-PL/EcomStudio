import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { enforceLoginSecurity } from "@/lib/server/login-security";
import { ADMIN_GEN_UUID, adminGate, fileTokenKey } from "@/lib/server/admin-generation";
import { loadAdminAutomation } from "@/lib/server/admin-generation-automation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

/**
 * ADMIN-ONLY: „Przebieg automatyzacji” of one GrovShot job in the Generacje
 * inspector (V4.06). Loaded only when the admin opens that section. The role
 * and the step-up state are re-checked on every call (the V4.05 gate); the
 * admin's own session reads, so RLS decides as well. Read-only: no write, no
 * AI call, no credit — opening the inspector is already recorded by the
 * details call (admin.generation_viewed).
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const gate = await adminGate(supabase, enforceLoginSecurity);
  if (!gate.ok) return NextResponse.json({ ok: false, error: gate.error }, { status: gate.status, headers: NO_STORE });

  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!ADMIN_GEN_UUID.test(id)) return NextResponse.json({ ok: false, error: "invalid" }, { status: 400, headers: NO_STORE });

  const key = fileTokenKey();
  if (!key) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503, headers: NO_STORE });

  const loaded = await loadAdminAutomation(supabase, id, gate.userId, key, Math.floor(Date.now() / 1000));
  if (!loaded.ok) return NextResponse.json({ ok: false, error: loaded.error }, { status: loaded.status, headers: NO_STORE });
  return NextResponse.json({ ok: true, automation: loaded.automation }, { headers: NO_STORE });
}
