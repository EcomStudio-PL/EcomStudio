"use client";
import { Suspense, useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { CLARITY_COOKIES, clarityMayRecord, clarityProjectId } from "@/lib/analytics/clarity";
import { clarityStopped, stopClarity, type ClarityFn } from "@/lib/analytics/clarity-runtime";

/**
 * MICROSOFT CLARITY (V4.01) — READY FOR CONFIGURATION.
 *
 * Mounted by the root layout inside <ConsentGate category="analytics">, so it
 * exists only after an analytics consent and unmounts the moment that consent
 * is withdrawn. Without NEXT_PUBLIC_CLARITY_PROJECT_ID it renders nothing and
 * loads nothing. To switch it off: remove the variable (and redeploy).
 *
 *  - Loaded lazily, async, once per document, and only when the visitor is on
 *    a page Clarity may record (lib/analytics/clarity.ts — public marketing
 *    pages, never with `?auth=`). Landing on a private page loads nothing.
 *  - A client navigation to any other address STOPS the recording for the
 *    rest of this document (`clarity("stop")`: one final flush of what was
 *    recorded on the public page, then nothing is sent) — from
 *    instrumentation-client.ts, before the new page renders; the effect below
 *    is the backstop (e.g. `?auth=` pushed by the sign-in dialog). It is not
 *    restarted on the way back — a conservative rule rather than a clever one.
 *  - Consent Mode v2: analytics granted (that is why this is mounted), ads
 *    always denied — Clarity is used for UX only, never for advertising.
 *  - Withdrawal: `stop` and its cookies are dropped. Never `consentv2` with
 *    analytics denied: Clarity then restarts itself cookieless.
 *  - Masking: set "Strict" in the Clarity project settings; the auth dialog
 *    also carries data-clarity-mask as a second line of defence. Private
 *    pages need none: Clarity is never loaded on one, and is stopped before
 *    one is rendered after a client navigation.
 */

const PROJECT_ID = clarityProjectId(process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID);

/** One script per document, whatever remounts. */
let loaded = false;

function load(id: string): void {
  if (loaded) return;
  loaded = true;
  // Clarity's own queue stub: calls made before the tag arrives are replayed.
  if (!window.clarity) {
    const queue: unknown[][] = [];
    const stub: ClarityFn = (...args: unknown[]) => { queue.push(args); };
    stub.q = queue;
    window.clarity = stub;
  }
  window.clarity("consentv2", { ad_Storage: "denied", analytics_Storage: "granted" });
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.clarity.ms/tag/${encodeURIComponent(id)}`;
  script.dataset.clarity = "1";
  document.head.appendChild(script);
}

function dropClarityCookies(): void {
  const host = location.hostname;
  const domains = ["", host, `.${host.split(".").slice(-2).join(".")}`];
  for (const name of CLARITY_COOKIES) {
    for (const d of domains) {
      document.cookie = `${name}=; Max-Age=0; Path=/${d ? `; Domain=${d}` : ""}`;
    }
  }
}

export function Clarity() {
  if (!PROJECT_ID) return null;
  // useSearchParams() needs a Suspense boundary to keep the page static.
  return (
    <Suspense fallback={null}>
      <ClarityRecorder id={PROJECT_ID} />
    </Suspense>
  );
}

function ClarityRecorder({ id }: { id: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const phase = useRef<"idle" | "recording" | "stopped">(loaded ? "stopped" : "idle");

  useEffect(() => {
    if (clarityStopped()) { phase.current = "stopped"; return; }
    const allowed = clarityMayRecord(pathname, searchParams.toString());
    if (phase.current === "idle") {
      if (!allowed) return;
      load(id);
      phase.current = "recording";
    } else if (phase.current === "recording" && !allowed) {
      stopClarity();
      phase.current = "stopped";
    }
  }, [pathname, searchParams, id]);

  // Consent withdrawn (ConsentGate unmounts this) or the layout went away.
  useEffect(() => () => {
    if (phase.current === "recording") stopClarity();
    phase.current = "stopped";
    dropClarityCookies();
  }, []);

  return null;
}
