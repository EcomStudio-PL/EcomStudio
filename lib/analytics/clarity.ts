/**
 * MICROSOFT CLARITY — the rules, with no browser in them (V4.01).
 *
 * Clarity records sessions (heatmaps, replays). That is only acceptable on the
 * PUBLIC MARKETING pages, so where it may record is an ALLOWLIST, not a list
 * of exceptions: a page nobody thought about is a page that is not recorded.
 * Never the customer panel, the generators, the library, the checkout, the
 * admin, a token page or the sign-in / sign-up dialog (which opens OVER a
 * public page — `?auth=` in the address).
 *
 * Off until NEXT_PUBLIC_CLARITY_PROJECT_ID holds a project id; it then loads
 * only after an ANALYTICS cookie consent (components/analytics/clarity.tsx).
 */

/** Clarity project ids are short lowercase alphanumerics ("abc123xyz9"). */
const CLARITY_ID_RE = /^[a-z0-9]{6,20}$/i;

/** The configured project id, or null — a missing or malformed value turns
 *  Clarity off entirely (no script, no request, no error). */
export function clarityProjectId(raw: string | null | undefined): string | null {
  const id = (raw ?? "").trim();
  return CLARITY_ID_RE.test(id) ? id : null;
}

/** Query parameters a recordable address may carry: campaign tags and the ad
 *  networks' click ids. Anything else (a referral code, an OAuth code, a
 *  newsletter token, a search) makes the address unrecordable. */
const SAFE_PARAMS = /^(utm_(source|medium|campaign|content|term)|fbclid|gclid)$/;

const BLOG_POST = /^\/blog\/[a-z0-9][a-z0-9-]{0,159}$/i;

/** May Clarity record this address? `search` with or without the leading "?". */
export function clarityMayRecord(pathname: string, search: string): boolean {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  for (const key of params.keys()) {
    if (!SAFE_PARAMS.test(key)) return false;
  }
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return path === "/" || path === "/plany" || path === "/blog" || BLOG_POST.test(path);
}

/** Cookies Clarity writes on our domain — dropped when the consent is withdrawn. */
export const CLARITY_COOKIES = ["_clck", "_clsk"] as const;
