import { clarityMayRecord } from "@/lib/analytics/clarity";

/**
 * Microsoft Clarity's switch, shared by the recorder component and
 * instrumentation-client.ts (V4.01). Browser-only; tiny on purpose — the
 * instrumentation file is part of every page's first bundle.
 */

export type ClarityFn = ((...args: unknown[]) => void) & { q?: unknown[][] };
declare global {
  interface Window {
    clarity?: ClarityFn;
    /** Set once Clarity has been stopped in this document; never restarted. */
    __gbClarityStopped?: boolean;
  }
}

export function clarityStopped(): boolean {
  return window.__gbClarityStopped === true;
}

/** End the recording for the rest of this document (one final flush of what
 *  was recorded on the public page, then nothing is sent). */
export function stopClarity(): void {
  window.__gbClarityStopped = true;
  try { window.clarity?.("stop"); } catch { /* the tag may not have arrived yet */ }
}

/**
 * Called by Next.js BEFORE a client navigation renders (instrumentation-client
 * onRouterTransitionStart): leaving for an address Clarity may not record
 * stops it while the public page is still the one on screen — an effect after
 * the new page's render would come too late, the final flush would carry it.
 */
export function clarityBeforeNavigation(href: string): void {
  if (typeof window.clarity !== "function" || clarityStopped()) return;
  let url: URL;
  try { url = new URL(href, window.location.href); } catch { stopClarity(); return; }
  if (url.origin === window.location.origin && clarityMayRecord(url.pathname, url.search)) return;
  stopClarity();
}
