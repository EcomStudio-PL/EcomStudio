"use client";
import { useEffect, useRef } from "react";
import { trackEvent } from "@/components/analytics/google-analytics";

/**
 * GA4 `sign_up` — V4.02: THE ACCOUNT REALLY EXISTS.
 *
 * The registration form cannot know it: a repeat sign-up of a known address
 * gets the same "check your inbox" answer by design (no account enumeration),
 * so that answer is `signup_request_accepted`. The first confirmation of the
 * address can: /auth/verified renders this only when the session it was just
 * given belongs to an address confirmed in the last few minutes — a new
 * account's own link, never an e-mail change or a later sign-in.
 *
 * Once per account per browser (`ecs_ga_signup:<opaque key>` — a hash, never
 * the id or the address; nothing of it is sent), and the mark is written only
 * when the event actually went out, so a visitor who accepts analytics a
 * moment later and reloads is still counted. Consent-gated inside trackEvent.
 */
export function SignUpConfirmed({ onceKey }: { onceKey: string }) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const key = `ecs_ga_signup:${onceKey}`;
    try {
      if (window.localStorage.getItem(key)) return;
    } catch {
      // No storage: the ref above still stops a repeat in this page.
    }
    if (!trackEvent("sign_up", { method: "email" })) return;
    try { window.localStorage.setItem(key, "1"); } catch { /* see above */ }
  }, [onceKey]);
  return null;
}
