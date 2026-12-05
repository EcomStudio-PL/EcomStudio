/**
 * COOKIE CONSENT — the one record of what a visitor allowed (05.12.2026).
 *
 * Shared by the browser (the banner writes it, GA4 and the Meta Pixel read it)
 * and the server (the Meta relay and checkout read it from the request). No
 * DOM and no Node here, so both sides parse it with the same code.
 *
 * Categories, as Polityka cookies describes them: necessary (always, no
 * choice — this cookie itself is one), analytics (GA4) and marketing (Meta
 * Pixel / Conversions API). Both optional categories are OFF until the visitor
 * turns them on; the browser's settings are never read as consent; a Global
 * Privacy Control signal is a refusal unless the visitor explicitly opts in.
 *
 * THE VERSION re-asks everyone when it changes (a new category, a new
 * provider): a stored choice for an older version counts as no choice.
 */

export const CONSENT_COOKIE = "ecs_consent";
/** Bump when the banner's scope changes; every visitor is asked again. */
export const CONSENT_VERSION = "2026-12-05";
/** 12 months — Polityka cookies, „Ustawienia zgody cookies”. */
export const CONSENT_MAX_AGE_S = 365 * 24 * 60 * 60;
/** The first-party attribution note (UTM, fbclid, landing page) — written
 *  only after a marketing consent; 90 days, Meta's own click window. */
export const ATTR_COOKIE = "ecs_attr";
export const ATTR_MAX_AGE_S = 90 * 24 * 60 * 60;
/** The anchor that opens the cookie settings from any link on any page. */
export const CONSENT_SETTINGS_HASH = "#ustawienia-cookies";

export type Consent = {
  version: string;
  analytics: boolean;
  marketing: boolean;
  /** Random per browser — ties the proof log and queued events to one choice. */
  id: string;
  /** When the choice was made (ms). */
  ts: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `<version>~<a><m>~<id>~<ts36>` — cookie-safe, no encoding needed. */
export function serializeConsent(c: Consent): string {
  return `${c.version}~${c.analytics ? 1 : 0}${c.marketing ? 1 : 0}~${c.id}~${Math.max(0, Math.floor(c.ts)).toString(36)}`;
}

/** Anything malformed is "no choice" — never a guessed consent. */
export function parseConsent(raw: string | null | undefined): Consent | null {
  if (!raw) return null;
  let value = raw;
  try { value = decodeURIComponent(raw); } catch { /* as is */ }
  const parts = value.split("~");
  if (parts.length !== 4) return null;
  const [version, flags, id, ts36] = parts as [string, string, string, string];
  if (!/^[0-9a-z-]{1,32}$/i.test(version) || !/^[01]{2}$/.test(flags) || !UUID.test(id)) return null;
  const ts = parseInt(ts36, 36);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return { version, analytics: flags[0] === "1", marketing: flags[1] === "1", id, ts };
}

/** A stored choice that still answers the current banner. */
export function currentConsent(raw: string | null | undefined): Consent | null {
  const c = parseConsent(raw);
  return c && c.version === CONSENT_VERSION ? c : null;
}

/** One cookie out of a `Cookie:` header / `document.cookie` string. */
export function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/* ── first-party attribution (only ever written after a marketing consent) ── */

export type Attribution = {
  utm: Partial<Record<(typeof UTM_KEYS)[number], string>>;
  fbclid: string | null;
  landing: string | null;
  ts: number;
};

export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;

const clip = (v: string | null | undefined, n: number) => (v ? v.slice(0, n) : null);

/** The campaign part of an address — UTM and fbclid, nothing else. */
export function attributionFromUrl(href: string, now: number): Attribution | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  const utm: Attribution["utm"] = {};
  for (const k of UTM_KEYS) {
    const v = url.searchParams.get(k);
    if (v) utm[k] = v.replace(/[^\p{L}\p{N} ._\-+/]/gu, "").slice(0, 100);
  }
  const fbclid = url.searchParams.get("fbclid");
  const cleanFbclid = fbclid && /^[A-Za-z0-9_-]{10,500}$/.test(fbclid) ? fbclid : null;
  if (Object.keys(utm).length === 0 && !cleanFbclid) return null;
  return { utm, fbclid: cleanFbclid, landing: clip(url.pathname, 300), ts: now };
}

export function serializeAttribution(a: Attribution): string {
  return encodeURIComponent(JSON.stringify(a));
}

export function parseAttribution(raw: string | null | undefined): Attribution | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(decodeURIComponent(raw)) as Partial<Attribution>;
    if (!v || typeof v !== "object") return null;
    const utm: Attribution["utm"] = {};
    for (const k of UTM_KEYS) {
      const x = (v.utm as Record<string, unknown> | undefined)?.[k];
      if (typeof x === "string" && x) utm[k] = x.slice(0, 100);
    }
    return {
      utm,
      fbclid: typeof v.fbclid === "string" && /^[A-Za-z0-9_-]{10,500}$/.test(v.fbclid) ? v.fbclid : null,
      landing: typeof v.landing === "string" ? v.landing.slice(0, 300) : null,
      ts: typeof v.ts === "number" && Number.isFinite(v.ts) ? v.ts : 0,
    };
  } catch {
    return null;
  }
}
