import { clarityBeforeNavigation } from "@/lib/analytics/clarity-runtime";

/**
 * Next.js client instrumentation (V4.01). Its only job: Microsoft Clarity must
 * stop BEFORE a client navigation renders a page it may not record (customer
 * panel, generators, library, checkout, admin) — see lib/analytics/clarity.ts.
 * A no-op while Clarity is not loaded (no project id, no consent, or a page it
 * never started on).
 */
export function onRouterTransitionStart(href: string): void {
  clarityBeforeNavigation(href);
}
