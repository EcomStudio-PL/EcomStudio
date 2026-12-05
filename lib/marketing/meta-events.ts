/**
 * META ADS — the rules that need no browser and no database (05.12.2026).
 *
 * Which events exist, which page is "content", what an address may say, what
 * an event may carry and how a Conversions API event is put together. The
 * Pixel component, the relay route and the sender all import this, so one
 * allowlist decides what can ever reach Meta — and the unit tests read it
 * without a network.
 *
 * NOTHING PRIVATE IS EVER BUILT HERE: no prompt, photo, product name, file,
 * library entry or form field has a path into an event. Custom data is
 * rebuilt key by key from a fixed list per event; a key that is not on the
 * list is dropped, whatever the caller passed.
 */

/** Graph API version of the Conversions API endpoint. Supported versions
 *  live ~2 years; bump deliberately. */
export const META_GRAPH_VERSION = "v24.0";

export const META_EVENTS = [
  "PageView", "ViewContent", "CompleteRegistration", "StartTrial", "FirstGeneration",
  "GenerationCompleted", "InitiateCheckout", "Subscribe", "Purchase",
] as const;
export type MetaEventName = (typeof META_EVENTS)[number];

/** The admin's switches: every event, plus renewals of a subscription
 *  (Purchase charged by Stripe on its schedule). Unknown = ON in the database. */
export const META_TOGGLES = [...META_EVENTS, "PurchaseRenewal"] as const;
export type MetaToggle = (typeof META_TOGGLES)[number];

/** Custom events (not in Meta's standard list): sent under these exact names. */
export const META_CUSTOM_EVENTS: readonly MetaEventName[] = ["FirstGeneration", "GenerationCompleted"];

/** Sent from the browser (Pixel) AND relayed to the Conversions API under the
 *  same name and event_id — Meta keeps one. Everything else is server-only. */
export const META_BROWSER_EVENTS = ["PageView", "ViewContent"] as const;
export type MetaBrowserEvent = (typeof META_BROWSER_EVENTS)[number];

/** The tool ids an event may name — never anything a customer typed. */
export const META_TOOL_IDS = ["grovshot", "custom_prompt", "packshot", "thumbnail", "other"] as const;

/* ── addresses ─────────────────────────────────────────────────────────── */

/** Never tracked at all: the admin panel, auth and API routes, previews and
 *  the per-recipient token pages. */
const EXCLUDED_PREFIXES = ["/admin", "/auth", "/api", "/podglad", "/wypisz-sie", "/potwierdz-zapis", "/probe"];

export function isTrackablePath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  return !EXCLUDED_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`));
}

const UUID_SEG = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Any segment that looks like an identifier (uuid, long hex/number, a
 *  referral or share code) becomes `:id` — a URL never names a record. */
function safeSegment(seg: string, prev: string | undefined): string {
  if (UUID_SEG.test(seg) || /^[0-9a-f]{16,}$/i.test(seg) || /^\d{4,}$/.test(seg)) return ":id";
  if (prev === "r") return ":code";
  return seg.length > 60 ? ":id" : seg;
}

/** The path an event may report: identifiers masked, no query, no fragment. */
export function sanitizeEventPath(pathname: string): string {
  const raw = (pathname.split(/[?#]/)[0] ?? "/") || "/";
  const segs = raw.split("/").filter(Boolean);
  const out = segs.map((s, i) => safeSegment(s, segs[i - 1]));
  return `/${out.join("/")}`.slice(0, 300);
}

/** event_source_url: origin + sanitised path. */
export function eventSourceUrl(origin: string, path: string | null | undefined): string {
  return `${origin.replace(/\/$/, "")}${sanitizeEventPath(path ?? "/")}`;
}

/**
 * VIEWCONTENT: opening a tool or the pricing page. The id is the tool's own
 * catalogue key, never anything in the page.
 */
export function viewContentFor(pathname: string): string | null {
  const p = pathname.toLowerCase().replace(/\/+$/, "") || "/";
  if (p === "/plany" || p === "/plan" || p === "/pricing") return "pricing";
  if (p === "/prompts" || p.startsWith("/prompts/")) return "grovshot";
  if (p === "/generator") return "custom_prompt";
  if (p === "/narzedzia/packshot") return "packshot";
  if (p === "/k/ecommerce/thumbnail") return "thumbnail";
  const tool = /^\/(?:tools|narzedzia)\/([a-z0-9_-]{2,40})$/.exec(p);
  return tool ? tool[1]!.replace(/-/g, "_") : null;
}

/* ── event ids ─────────────────────────────────────────────────────────── */

/** A browser event id: `pv:` / `vc:` + a random id. Server-side ids are
 *  built in SQL from the business key (gen:<job>, purchase:<payment>, …). */
export const BROWSER_EVENT_ID = /^(pv|vc):[A-Za-z0-9-]{8,64}$/;

export function browserEventPrefix(name: MetaBrowserEvent): "pv" | "vc" {
  return name === "PageView" ? "pv" : "vc";
}

/* ── custom data: an allowlist per event ───────────────────────────────── */

type Scalar = string | number | boolean;
export type CustomData = Record<string, Scalar | string[]>;

const MONEY = ["value", "currency"] as const;
const ALLOWED: Record<MetaEventName, readonly string[]> = {
  PageView: [],
  ViewContent: ["content_ids", "content_type", "content_name"],
  CompleteRegistration: ["status"],
  StartTrial: [...MONEY, "credits"],
  FirstGeneration: ["tool"],
  GenerationCompleted: ["tool"],
  InitiateCheckout: [...MONEY, "content_ids", "content_type", "num_items", "purchase_type"],
  Subscribe: [...MONEY, "plan", "billing_period"],
  Purchase: [...MONEY, "content_ids", "content_type", "purchase_type", "plan", "billing_period"],
};

const SAFE_TEXT = /^[A-Za-z0-9_.:-]{1,64}$/;

/** Rebuilds custom_data from the allowlist; anything else is dropped. */
export function safeCustomData(event: MetaEventName, raw: unknown): CustomData {
  const out: CustomData = {};
  if (!raw || typeof raw !== "object") return out;
  const src = raw as Record<string, unknown>;
  for (const key of ALLOWED[event]) {
    const v = src[key];
    if (v === undefined || v === null) continue;
    if (key === "value") {
      const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
      if (Number.isFinite(n) && n >= 0 && n < 1e7) out.value = Math.round(n * 100) / 100;
    } else if (key === "currency") {
      if (typeof v === "string" && /^[A-Za-z]{3}$/.test(v)) out.currency = v.toUpperCase();
    } else if (key === "credits" || key === "num_items") {
      if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1e6) out[key] = v;
    } else if (key === "content_ids") {
      if (Array.isArray(v)) {
        const ids = v.filter((x): x is string => typeof x === "string" && SAFE_TEXT.test(x)).slice(0, 5);
        if (ids.length) out.content_ids = ids;
      }
    } else if (key === "tool") {
      if (typeof v === "string") out.tool = (META_TOOL_IDS as readonly string[]).includes(v) ? v : "other";
    } else if (typeof v === "string" && SAFE_TEXT.test(v)) {
      out[key] = v;
    }
  }
  return out;
}

/* ── the Conversions API event ─────────────────────────────────────────── */

/** One claimed outbox row, as meta_outbox_claim hands it over. */
export type ClaimedEvent = {
  id: string;
  event_id: string;
  event_name: MetaEventName;
  event_time: number;
  path: string | null;
  custom_data: unknown;
  action_source: "website" | "system_generated";
  test: boolean;
  attempts: number;
  /** SHA-256 hex, computed in the database. */
  em: string | null;
  /** SHA-256 hex of the account id. */
  external_id: string | null;
  fbp: string | null;
  fbc: string | null;
  ip: string | null;
  ua: string | null;
};

export type CapiEvent = {
  event_name: string;
  event_time: number;
  event_id: string;
  action_source: "website" | "system_generated";
  event_source_url?: string;
  user_data: Record<string, string | string[]>;
  custom_data?: CustomData;
};

const HEX64 = /^[0-9a-f]{64}$/;
const FB_COOKIE = /^fb\.[0-9]\.[0-9]{9,16}\.[A-Za-z0-9_.-]{1,500}$/;

/**
 * user_data, the matching keys Meta documents: hashed e-mail and external id
 * (hashed before they reach this code), and the four unhashed browser keys.
 * Nothing else — no name, phone, address or city is ever sent.
 */
export function buildCapiEvent(row: ClaimedEvent, origin: string): CapiEvent {
  const user: Record<string, string | string[]> = {};
  if (row.em && HEX64.test(row.em)) user.em = [row.em];
  if (row.external_id && HEX64.test(row.external_id)) user.external_id = [row.external_id];
  if (row.fbp && FB_COOKIE.test(row.fbp)) user.fbp = row.fbp;
  if (row.fbc && FB_COOKIE.test(row.fbc)) user.fbc = row.fbc;
  if (row.ip && row.ip.length <= 64) user.client_ip_address = row.ip;
  if (row.ua && row.ua.length <= 512) user.client_user_agent = row.ua;

  // A website event needs the browser's user agent (Meta's rule). A server
  // fact without one — a renewal, a purchase made on another device long
  // after the last visit — is reported as system_generated instead.
  const website = row.action_source === "website" && Boolean(user.client_user_agent);
  const custom = safeCustomData(row.event_name, row.custom_data);
  return {
    event_name: row.event_name,
    event_time: Math.floor(row.event_time),
    event_id: row.event_id,
    action_source: website ? "website" : "system_generated",
    ...(website ? { event_source_url: eventSourceUrl(origin, row.path) } : {}),
    user_data: user,
    ...(Object.keys(custom).length ? { custom_data: custom } : {}),
  };
}

/** `_fbc` when the Pixel did not set one: `fb.1.<ms>.<fbclid>` (Meta's format). */
export function fbcFromClickId(fbclid: string | null | undefined, ms: number): string | null {
  return fbclid && /^[A-Za-z0-9_-]{10,500}$/.test(fbclid) ? `fb.1.${Math.floor(ms)}.${fbclid}` : null;
}

/* ── Meta's answer, reduced to a code that is safe to store ────────────── */

export type SendOutcome = { ok: true } | { ok: false; error: string; retryable: boolean };

/** Graph error codes that mean "later": throttling, temporary, unknown. */
const RETRYABLE_CODES = new Set([1, 2, 4, 17, 32, 341, 368, 613]);

/**
 * Only codes — `meta_<code>[_<subcode>]` or `http_<status>` — never Meta's
 * message text, which can quote the request.
 */
export function outcomeOf(status: number, body: unknown): SendOutcome {
  if (status >= 200 && status < 300) {
    const received = (body as { events_received?: unknown } | null)?.events_received;
    return typeof received === "number" && received > 0 ? { ok: true } : { ok: false, error: "meta_not_received", retryable: true };
  }
  const err = (body as { error?: { code?: unknown; error_subcode?: unknown } } | null)?.error;
  const code = typeof err?.code === "number" ? err.code : null;
  const sub = typeof err?.error_subcode === "number" ? err.error_subcode : null;
  const label = code !== null ? `meta_${code}${sub !== null ? `_${sub}` : ""}` : `http_${status}`;
  const retryable = status >= 500 || status === 429 || (code !== null && RETRYABLE_CODES.has(code));
  return { ok: false, error: label, retryable };
}
