import "server-only";
import { after } from "next/server";
import { dispatchToken } from "@/lib/server/server-token";
import type { BeginResult } from "@/lib/server/checkout";
import { safeCustomData } from "@/lib/marketing/meta-events";
import { contextJson, metaEnvAllowed, requestContext, flushMetaOutbox, serverClient } from "@/lib/server/meta/capi";

/**
 * INITIATECHECKOUT — a payment the customer is about to confirm was created
 * (05.12.2026, 0194). Called by the checkout action AFTER beginCheckout
 * answered ok, and never awaited by it: whatever happens here, the customer
 * gets their client secret exactly as before.
 *
 * The event id is the Stripe reference of that payment, so opening the same
 * checkout again (which reuses the open PaymentIntent / subscription) is the
 * same event, not a second one. Only with the browser's marketing "yes".
 * GrovNews is not a plan or a top-up and is not reported.
 */
export function reportInitiateCheckout(
  headers: Headers, userId: string, workspaceId: string, result: BeginResult,
): void {
  const run = async () => {
    try {
      if (!result.ok || !metaEnvAllowed()) return;
      const q = result.quote;
      if (q.kind !== "subscription" && q.kind !== "credit_package" && q.kind !== "custom_credits") return;
      const ctx = requestContext(headers);
      if (!ctx.consent?.marketing) return;
      const token = dispatchToken();
      if (!token || !/^[A-Za-z0-9_]{6,120}$/.test(result.reference)) return;
      const custom = safeCustomData("InitiateCheckout", {
        value: q.amountCents / 100,
        currency: q.currency,
        content_ids: [q.kind === "subscription" ? "plan" : "topup"],
        content_type: "product",
        num_items: 1,
        purchase_type: q.kind === "subscription" ? "subscription" : "topup",
      });
      const { data } = await serverClient().rpc("meta_relay_enqueue", {
        p_token: token, p_event: "InitiateCheckout", p_event_id: `ic:${result.reference}`,
        p_user: userId, p_workspace: workspaceId, p_consent_id: ctx.consent.id, p_path: "/checkout",
        p_custom: custom, p_ctx: contextJson(ctx), p_browser: false,
      });
      if (data === "queued") await flushMetaOutbox();
    } catch {
      /* marketing never fails a checkout */
    }
  };
  // After the response: the customer never waits for this.
  try { after(run); } catch { /* no request scope: not reported */ }
}
