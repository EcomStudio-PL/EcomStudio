import { clarityBeforeNavigation } from "@/lib/analytics/clarity-runtime";

/**
 * Next.js client instrumentation (V4.01, V4.03). Its only job: Microsoft
 * Clarity must stop BEFORE a client navigation renders a page it may not
 * record (customer panel, generators, library, checkout, admin) — and that
 * navigation becomes a full page load (a new document, no recorder in it) —
 * see lib/analytics/clarity-runtime.ts. A no-op while Clarity is not loaded
 * (no project id, no consent, or a page it never started on).
 */
export function onRouterTransitionStart(href: string, navigationType: "push" | "replace" | "traverse"): void {
  clarityBeforeNavigation(href, navigationType);
}
