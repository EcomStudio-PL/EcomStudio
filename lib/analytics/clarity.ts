/**
 * MICROSOFT CLARITY — the rules, with no browser in them (V4.01, V4.03).
 *
 * Clarity records sessions (heatmaps, replays). That is only acceptable for a
 * VISITOR (never a signed-in customer) on PUBLIC pages, so where it may record
 * is an ALLOWLIST, not a list of exceptions: a page nobody thought about is a
 * page that is not recorded. Never the customer panel, the library, the
 * checkout, the admin, a token page, an address with an unknown parameter or a
 * credential-looking fragment.
 *
 * V4.03 (activation): the public subpages and the public tool pages (a
 * visitor's — the same paths are a member's private generators, so never with
 * a session) and the sign-in / sign-up dialog over them (`?auth=register|login`
 * with a plain `next` path; the dialog is masked, so its opening, the switch
 * and the buttons are visible, never what is typed).
 *
 * Off until NEXT_PUBLIC_CLARITY_PROJECT_ID holds a project id; it then loads
 * only after an ANALYTICS cookie consent given once the banner named Clarity
 * (CLARITY_NOTICE_KEY) — components/analytics/clarity.tsx.
 */

/** Clarity project ids are short lowercase alphanumerics ("abc123xyz9"). */
const CLARITY_ID_RE = /^[a-z0-9]{6,20}$/i;

/** The configured project id, or null — a missing or malformed value turns
 *  Clarity off entirely (no script, no request, no error). */
export function clarityProjectId(raw: string | null | undefined): string | null {
  const id = (raw ?? "").trim();
  return CLARITY_ID_RE.test(id) ? id : null;
}

/**
 * The banner and the cookie settings name Microsoft Clarity from V4.03 on.
 * An analytics consent given BEFORE that (when they named Google Analytics
 * only) keeps working for GA4 exactly as before — nobody is asked again — but
 * is not stretched to a session recorder the visitor was never told about.
 *
 * So the banner, when it saves a choice with analytics, also notes in this
 * browser WHICH choice was made with Clarity named: `<consent id>.<ts>`
 * (components/marketing/consent.tsx). Clarity starts only when that note
 * matches the current consent — exactly the choices made on the new text,
 * whatever the deploy's timing. No note (an older choice, storage blocked) =
 * no Clarity; GA4 and the Pixel are unaffected.
 */
export const CLARITY_NOTICE_KEY = "ecs_clarity_notice";

export function clarityNoticeFor(consent: { id: string; ts: number }): string {
  return `${consent.id}.${consent.ts}`;
}

/** Query parameters a recordable address may carry: campaign tags and the ad
 *  networks' click ids. Anything else (a referral code, an OAuth code, a
 *  newsletter token, a search, an e-mail, an error) makes it unrecordable. */
const SAFE_PARAMS = /^(utm_(source|medium|campaign|content|term|id)|fbclid|gclid)$/;
/** The sign-in dialog's own two: which side, and where it returns to — a
 *  plain same-site path, nothing else (no query, no fragment, no scheme). */
const AUTH_MODES = new Set(["register", "login"]);
const SAFE_NEXT = /^\/(?:[a-z0-9][a-z0-9/_-]{0,159})?$/i;

const BLOG_POST = /^\/blog\/[a-z0-9][a-z0-9-]{0,159}$/i;

/** Public marketing and legal pages (the sitemap's, minus /login /register,
 *  which only forward to `/?auth=`). */
const PUBLIC_PAGES = new Set([
  "/", "/plany", "/blog", "/o-nas", "/kontakt", "/faq",
  "/regulamin", "/polityka-prywatnosci", "/polityka-cookies", "/umowa-powierzenia-danych",
]);

/**
 * The public tool pages (lib/public-tools.ts — isPublicToolPath; kept as one
 * regex here so the first bundle does not carry the tool catalogue; the
 * analytics tests hold the two equal). For a VISITOR only: signed in, the same
 * paths are the customer's own generators.
 */
const PUBLIC_TOOL = /^\/(?:prompts|generator|tools|tools\/[a-z_]{1,40}|narzedzia\/packshot|k\/[a-z0-9-]{1,40}\/[A-Za-z0-9]{1,40})$/;

/** A fragment may be an in-page anchor; one with "=" (an OAuth / magic-link
 *  token) or anything longer is not recorded. */
const SAFE_HASH = /^#?[a-z0-9-]{0,40}$/i;

/** May Clarity record this address, for this viewer? `hash` with or without
 *  the "#"; `signedIn`: a Supabase session cookie is present. */
export function clarityMayRecord(pathname: string, search: string, opts?: { hash?: string; signedIn?: boolean }): boolean {
  if (opts?.signedIn) return false;
  if (opts?.hash && !SAFE_HASH.test(opts.hash)) return false;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  for (const [key, value] of params) {
    if (SAFE_PARAMS.test(key)) continue;
    if (key === "auth" && AUTH_MODES.has(value)) continue;
    if (key === "next" && params.has("auth") && SAFE_NEXT.test(value)) continue;
    return false;
  }
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return PUBLIC_PAGES.has(path) || BLOG_POST.test(path) || PUBLIC_TOOL.test(path);
}

/** Is this a public tool page (for `tool_click`)? */
export function clarityToolPath(pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return PUBLIC_TOOL.test(path) && path !== "/tools";
}

/**
 * Custom events Clarity receives — names only, never a parameter (no form
 * content, no error text, no id). The GA4 funnel names are forwarded by
 * trackEvent (components/analytics/google-analytics.tsx); the others are
 * read off the route and clicks by the recorder.
 */
export const CLARITY_EVENTS = [
  "hero_view",
  "signup_cta_click",
  "signup_form_open",
  "signup_form_submit",
  "signup_error",
  "login_form_open",
  "tool_click",
  "pricing_view",
] as const;
export type ClarityEvent = (typeof CLARITY_EVENTS)[number];

export function isClarityEvent(name: string): name is ClarityEvent {
  return (CLARITY_EVENTS as readonly string[]).includes(name);
}

/** Cookies Clarity writes on our domain — dropped when the consent is withdrawn. */
export const CLARITY_COOKIES = ["_clck", "_clsk"] as const;

/** A Supabase session cookie (`sb-<ref>-auth-token`, possibly chunked `.0`,
 *  `.1`) with a value — a signed-in viewer. */
export function hasSessionCookie(cookieString: string): boolean {
  return /(?:^|;\s*)sb-[^=;]+-auth-token(?:\.\d+)?=[^;\s]/.test(cookieString);
}
