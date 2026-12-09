import { clarityMayRecord, hasSessionCookie, isClarityEvent } from "@/lib/analytics/clarity";

/**
 * Microsoft Clarity's switch, shared by the recorder component and
 * instrumentation-client.ts (V4.01, V4.03). Browser-only; tiny on purpose —
 * the instrumentation file is part of every page's first bundle.
 */

export type ClarityFn = ((...args: unknown[]) => void) & { q?: unknown[][] };
declare global {
  interface Window {
    clarity?: ClarityFn;
    /** Set once the Clarity tag was requested in this document. */
    __gbClarityLoaded?: boolean;
    /** Set once Clarity has been stopped in this document; never restarted. */
    __gbClarityStopped?: boolean;
  }
}

export function clarityStopped(): boolean {
  return window.__gbClarityStopped === true;
}

/** Loaded in this document and not stopped. */
export function clarityRecording(): boolean {
  return window.__gbClarityLoaded === true && !clarityStopped();
}

/** May Clarity record `url` (default: the current address) for this viewer —
 *  a Supabase session cookie means a customer or an admin: never. */
export function clarityMayRecordUrl(url?: URL): boolean {
  const u = url ?? new URL(window.location.href);
  return clarityMayRecord(u.pathname, u.search, { hash: u.hash, signedIn: hasSessionCookie(document.cookie) });
}

/** End the recording for the rest of this document (one final flush of what
 *  was recorded on the public page, then nothing is sent). `stop` is part of
 *  the Clarity tag's command set but not of Microsoft's documented API, so
 *  leaving for a private page does not rest on it alone — see below. */
export function stopClarity(): void {
  window.__gbClarityStopped = true;
  try { window.clarity?.("stop"); } catch { /* the tag may not have arrived yet */ }
}

/** A custom event — its NAME only (lib/analytics/clarity.ts CLARITY_EVENTS),
 *  only while recording. Never a parameter: no form content, no error text. */
export function clarityEvent(name: string): void {
  if (!isClarityEvent(name) || !clarityRecording()) return;
  try { window.clarity?.("event", name); } catch { /* never breaks the caller */ }
}

/**
 * Called by Next.js BEFORE a client navigation renders (instrumentation-client
 * onRouterTransitionStart). In a document where the Clarity tag was loaded,
 * leaving for an address it may not record (the panel, the library, the
 * checkout, the admin, an unknown parameter, a signed-in view) STOPS it while
 * the public page is still on screen and then crosses a DOCUMENT BOUNDARY: a
 * full load of that address instead of the client render. A new document has
 * no recorder in it (the destination is not on the allowlist, so it never
 * loads there) — the guarantee does not depend on `stop` doing what it says.
 * A document Clarity never loaded in navigates exactly as before.
 */
export function clarityBeforeNavigation(href: string, navigationType?: "push" | "replace" | "traverse"): void {
  if (window.__gbClarityLoaded !== true) return;
  let url: URL;
  try { url = new URL(href, window.location.href); } catch { stopClarity(); return; }
  if (url.origin === window.location.origin && clarityMayRecordUrl(url)) return;
  stopClarity();
  if (url.origin !== window.location.origin) return; // the browser leaves this document anyway
  // push → a new history entry; replace / back-forward → this entry, loaded fresh.
  if (navigationType === "push") window.location.assign(url.href);
  else window.location.replace(url.href);
}
