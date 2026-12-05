import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentWorkspace } from "@/lib/services/workspace";
import { dispatchToken } from "@/lib/server/server-token";
import { clientIp, rateLimit } from "@/lib/server/rate-limit";
import {
  contextJson, metaEnvAllowed, requestContext, scheduleMetaFlush, serverClient,
} from "@/lib/server/meta/capi";
import {
  BROWSER_EVENT_ID, META_BROWSER_EVENTS, isTrackablePath, safeCustomData, sanitizeEventPath, viewContentFor,
  type MetaBrowserEvent,
} from "@/lib/marketing/meta-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * THE PIXEL'S SERVER TWIN (05.12.2026, 0194).
 *
 * The browser fired PageView / ViewContent through the Pixel with an
 * event_id; it posts the same name and id here and the same event goes to
 * the Conversions API — Meta keeps one of the two (deduplication by
 * event_name + event_id).
 *
 * The CONSENT IS RE-CHECKED HERE, from the visitor's own consent cookie: a
 * request without a current marketing "yes" is dropped, whatever the page
 * claims. Admin/auth/API paths, staff accounts, internal workspaces and
 * non-production deployments are refused too. The event's content is rebuilt
 * on the server from the path (a ViewContent names the tool, never anything
 * on the page). Always 204 — the browser has nothing to do with the answer.
 */

const NONE = () => new NextResponse(null, { status: 204 });

export async function POST(request: Request) {
  if (!metaEnvAllowed()) return NONE();
  if (!rateLimit(`meta:${clientIp(request)}`, 120, 60_000)) return NONE();
  const ctx = requestContext(request.headers);
  if (!ctx.consent?.marketing) return NONE();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const event = (META_BROWSER_EVENTS as readonly string[]).includes(String(body?.event)) ? (body!.event as MetaBrowserEvent) : null;
  const eventId = typeof body?.id === "string" && BROWSER_EVENT_ID.test(body.id) ? body.id : null;
  const rawPath = typeof body?.path === "string" ? body.path.slice(0, 500) : "";
  if (!event || !eventId || !rawPath.startsWith("/") || !isTrackablePath(rawPath)) return NONE();
  if (!eventId.startsWith(event === "PageView" ? "pv:" : "vc:")) return NONE();

  let custom = {};
  if (event === "ViewContent") {
    const content = viewContentFor(rawPath);
    if (!content) return NONE();
    custom = safeCustomData("ViewContent", { content_ids: [content], content_type: "product", content_name: content });
  }

  const token = dispatchToken();
  if (!token) return NONE();
  let userId: string | null = null;
  let workspaceId: string | null = null;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      userId = user.id;
      workspaceId = (await getCurrentWorkspace(supabase, user.id))?.id ?? null;
    }
  } catch {
    /* an anonymous event */
  }

  const { data } = await serverClient().rpc("meta_relay_enqueue", {
    p_token: token, p_event: event, p_event_id: eventId, p_user: userId, p_workspace: workspaceId,
    p_consent_id: ctx.consent.id, p_path: sanitizeEventPath(rawPath), p_custom: custom,
    p_ctx: contextJson(ctx), p_browser: true,
  });
  if (data === "queued") scheduleMetaFlush();
  return NONE();
}
