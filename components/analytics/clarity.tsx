"use client";
import { Suspense, useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { CLARITY_COOKIES, CLARITY_NOTICE_KEY, clarityNoticeFor, clarityProjectId, clarityToolPath } from "@/lib/analytics/clarity";
import { clarityEvent, clarityMayRecordUrl, clarityStopped, stopClarity, type ClarityFn } from "@/lib/analytics/clarity-runtime";
import { CONSENT_COOKIE, currentConsent, readCookie } from "@/lib/marketing/consent";

/**
 * MICROSOFT CLARITY (V4.01 prepared, V4.03 activated).
 *
 * Mounted by the root layout inside <ConsentGate category="analytics">, so it
 * exists only after an analytics consent and unmounts the moment that consent
 * is withdrawn. Without NEXT_PUBLIC_CLARITY_PROJECT_ID it renders nothing and
 * loads nothing. To switch it off: remove the variable (and redeploy).
 *
 *  - Only for a consent given on the banner that NAMES Clarity (V4.03 — the
 *    note in lib/analytics/clarity.ts CLARITY_NOTICE_KEY); an older analytics
 *    consent keeps GA4 and is not stretched to a recorder.
 *  - Loaded lazily, async, once per document, after the page's load event at
 *    an idle moment, and only for a VISITOR on an address Clarity may record (the allowlist in
 *    lib/analytics/clarity.ts). Landing anywhere else loads nothing.
 *  - A client navigation to any other address STOPS the recording and becomes
 *    a full page load (instrumentation-client.ts → clarityBeforeNavigation);
 *    the effect below is the backstop for address changes the router does not
 *    announce (history.pushState). It is not restarted in that document.
 *    Signing in is a native form POST (or an OAuth round trip): a new document.
 *  - Consent Mode v2: analytics granted (that is why this is mounted), ads
 *    always denied — Clarity is used for UX only, never for advertising, and
 *    the banner's marketing consent names the Meta Pixel, not Clarity.
 *  - Withdrawal: `stop` and its cookies are dropped. Never `consentv2` with
 *    analytics denied: Clarity then restarts itself cookieless.
 *  - Masking: the sign-in dialog and a visitor's tool workspace carry
 *    data-clarity-mask (all text, inputs and images in them); inputs are
 *    masked everywhere by Clarity itself; set "Strict" in the project for more.
 *  - Custom events: names only (CLARITY_EVENTS) — the GA4 funnel ones through
 *    trackEvent, the rest read here off the route and clicks.
 */

const PROJECT_ID = clarityProjectId(process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID);

function load(id: string): void {
  if (window.__gbClarityLoaded) return;
  window.__gbClarityLoaded = true;
  // Clarity's own queue stub: calls made before the tag arrives are replayed.
  // Should Microsoft be unreachable, calls land in this queue and nothing else
  // happens — no error reaches the page.
  if (!window.clarity) {
    const queue: unknown[][] = [];
    const stub: ClarityFn = (...args: unknown[]) => { queue.push(args); };
    stub.q = queue;
    window.clarity = stub;
  }
  window.clarity("consentv2", { ad_Storage: "denied", analytics_Storage: "granted" });
  // The recorder (~30 KB, ~200 ms of script on a mid-range phone) waits for
  // the page's load event and an idle moment, so it never competes with
  // hydration, the LCP image or the GA4/Pixel start (V4.03, measured). Calls
  // made meanwhile wait in the queue above; stopped meanwhile (withdrawal,
  // leaving for a private page) → the tag is never requested at all.
  afterLoadIdle(() => {
    if (clarityStopped()) return;
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.clarity.ms/tag/${encodeURIComponent(id)}`;
    script.dataset.clarity = "1";
    document.head.appendChild(script);
  });
}

function afterLoadIdle(run: () => void): void {
  const idle = () => {
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 3000 });
    else setTimeout(run, 1);
  };
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", idle, { once: true });
}

/** The current analytics consent was given on the banner that names Clarity. */
function consentNamesClarity(): boolean {
  const consent = currentConsent(readCookie(document.cookie, CONSENT_COOKIE));
  if (!consent?.analytics) return false;
  try { return localStorage.getItem(CLARITY_NOTICE_KEY) === clarityNoticeFor(consent); } catch { return false; }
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
  const search = searchParams.toString();
  const phase = useRef<"idle" | "recording" | "stopped">(
    typeof window !== "undefined" && window.__gbClarityLoaded ? "stopped" : "idle",
  );
  const seen = useRef<{ path: string | null; auth: string | null }>({ path: null, auth: null });

  useEffect(() => {
    if (clarityStopped()) { phase.current = "stopped"; return; }
    const allowed = clarityMayRecordUrl();
    if (phase.current === "idle") {
      if (!allowed || !consentNamesClarity()) return;
      load(id);
      phase.current = "recording";
    } else if (phase.current === "recording" && !allowed) {
      stopClarity();
      phase.current = "stopped";
      return;
    }
    if (phase.current !== "recording") return;
    // Events read off the address: a page reached, the dialog's side chosen.
    const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
    const auth = new URLSearchParams(search).get("auth");
    if (path !== seen.current.path) {
      if (path === "/") clarityEvent("hero_view");
      else if (path === "/plany") clarityEvent("pricing_view");
    }
    if (auth === "login" && seen.current.auth !== "login") clarityEvent("login_form_open");
    seen.current = { path, auth };
  }, [pathname, search, id]);

  // A visitor's click on a public tool (a tile, a menu row, the dock).
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!a) return;
      let url: URL;
      try { url = new URL(a.getAttribute("href") ?? "", window.location.href); } catch { return; }
      if (url.origin === window.location.origin && clarityToolPath(url.pathname)) clarityEvent("tool_click");
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  // Consent withdrawn (ConsentGate unmounts this) or the layout went away.
  useEffect(() => () => {
    if (phase.current === "recording") stopClarity();
    phase.current = "stopped";
    dropClarityCookies();
  }, []);

  return null;
}
