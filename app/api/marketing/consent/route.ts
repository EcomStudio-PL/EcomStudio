import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { dispatchToken } from "@/lib/server/server-token";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";
import { contextJson, requestContext, scheduleMetaFlush, serverClient } from "@/lib/server/meta/capi";
import { CONSENT_VERSION } from "@/lib/marketing/consent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A COOKIE CONSENT DECISION, RECORDED (05.12.2026, 0194).
 *
 * The browser has already stored the choice in its own cookie (that is what
 * the site obeys); this records the PROOF Polityka cookies promises — date,
 * banner version, choices — and, for a signed-in visitor, makes the choice the
 * account's, so the server knows whether it may report that person's events
 * (registration, generations, purchases) to Meta at all:
 *   · "yes" releases what was waiting and keeps the ad-click attribution;
 *   · "no" cancels everything queued and deletes the attribution.
 *
 * `log: false` is the silent re-link after a sign-in (same choice, new
 * account link) — it updates the account without writing a second proof row.
 *
 * Always 200 with a code: a failure here must never break the banner.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function POST(request: Request) {
  if (!rateLimit(`consent:${clientIp(request)}`, 30, 60_000)) {
    return NextResponse.json({ ok: false, reason: "rate_limited" }, { status: 429 });
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const id = typeof body?.id === "string" && UUID.test(body.id) ? body.id : null;
  const analytics = body?.analytics === true;
  const marketing = body?.marketing === true;
  const source = body?.source === "settings" ? "settings" : "banner";
  const log = body?.log !== false;
  if (!id || body?.version !== CONSENT_VERSION) return NextResponse.json({ ok: false, reason: "invalid" });

  const token = dispatchToken();
  if (!token) return NextResponse.json({ ok: false, reason: "not_configured" });

  let userId: string | null = null;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    userId = user?.id ?? null;
  } catch {
    userId = null;
  }

  // Attribution travels only with a "yes" — on a "no" nothing about the
  // browser is sent to the database at all.
  const attr = marketing ? contextJson(requestContext(request.headers)) : null;
  const { data, error } = await serverClient().rpc("meta_consent_apply", {
    p_token: token, p_consent_id: id, p_user: userId, p_analytics: analytics, p_marketing: marketing,
    p_version: CONSENT_VERSION, p_source: source, p_attr: attr, p_log: log,
  });
  if (error) {
    console.error("consent.record", error.code ?? "rpc_error");
    return NextResponse.json({ ok: false, reason: "failed" });
  }
  // A "yes" may have released waiting events: send them after the response.
  if (marketing && userId) scheduleMetaFlush();
  return NextResponse.json({ ok: data === "ok", linked: userId !== null });
}
