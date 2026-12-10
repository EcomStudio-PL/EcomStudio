import "server-only";
import type { Client } from "@/lib/services/workspace";
import { isFeatureEnabled } from "@/lib/services/flags";
import { decideTrialWatermark } from "@/lib/server/trial-watermark/pipeline";
import { GROVSHOT_V2_FLAG } from "@/lib/grovshot-v2/stages";

/**
 * WHO GETS THE V2 ENGINE — decided on the server, per order.
 *
 *   · the feature flag `grovshot_engine_v2` (Admin → System): off = nobody;
 *     on with roles {admin} = admins only; no roles = everyone; plans /
 *     rollout narrow it further. The role is the profiles row of THIS user
 *     (the DB guards it against self-escalation) — never a cookie, a preview
 *     switch or anything the request carries;
 *   · a lifestyle session only — the advertising session stays on V1 (spec:
 *     „nie była jeszcze testowana”);
 *   · not a trial workspace: V2 delivers through its own path, which does
 *     not draw the trial watermark — a trial order stays on V1, which does.
 *
 * V4.06 (10.12.2026): the flag is the ONE switch. The margin projection
 * (lib/server/grovshot-v2/rollout.ts) no longer routes customers back to V1
 * behind the owner's back: it projected the earlier V2 template config at the
 * model's price and the old 19 zł/100 reference — never what a customer pays
 * (Cennik V2: analysis + GrovShot image) nor what a credit brings in (Pricing
 * V3) — so it kept every customer on V1 while the owner approved the engine
 * for them. It stays in Admin → GrovShot as information for price decisions.
 *
 * Anything that cannot be read means V1. A running order keeps the engine it
 * started on (its run kind), whatever the flag says later.
 */
export async function grovshotV2Enabled(
  supabase: Client, userId: string, workspaceId: string, opts: { sessionType?: string | null } = {},
): Promise<boolean> {
  if (opts.sessionType && opts.sessionType !== "lifestyle") return false;
  try {
    const [{ data: profile }, { data: sub }] = await Promise.all([
      supabase.from("profiles").select("role").eq("id", userId).maybeSingle(),
      supabase.from("subscriptions").select("subscription_plans(slug)")
        .eq("workspace_id", workspaceId).in("status", ["active", "trialing", "past_due"])
        .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    const planSlug = (sub as { subscription_plans?: { slug?: string } } | null)?.subscription_plans?.slug ?? "free";
    const role = profile?.role ?? "user";
    const on = await isFeatureEnabled(supabase, GROVSHOT_V2_FLAG, { role, planSlug, userId });
    if (!on) return false;
    const trial = await decideTrialWatermark(supabase, { workspaceId, credits: 1 });
    return "mode" in trial && trial.mode !== "trial";
  } catch {
    return false;
  }
}

/** The admin test path: only the real role from profiles. */
export async function isAdminUserId(supabase: Client, userId: string): Promise<boolean> {
  const { data } = await supabase.from("profiles").select("role").eq("id", userId).maybeSingle();
  return data?.role === "admin";
}
