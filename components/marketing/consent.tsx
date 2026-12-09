"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Cookie } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Switch } from "@/components/ui/record";
import { GA_MEASUREMENT_ID } from "@/lib/analytics/ga";
import { CLARITY_NOTICE_KEY, clarityNoticeFor } from "@/lib/analytics/clarity";
import {
  ATTR_COOKIE, ATTR_MAX_AGE_S, CONSENT_COOKIE, CONSENT_MAX_AGE_S, CONSENT_SETTINGS_HASH, CONSENT_VERSION,
  attributionFromUrl, currentConsent, readCookie, serializeAttribution, serializeConsent, type Consent,
} from "@/lib/marketing/consent";

/**
 * COOKIE CONSENT — the banner Polityka cookies describes (05.12.2026).
 *
 *   · First visit: a banner with three equal choices — accept all, reject
 *     all, settings. Both optional categories start unticked; rejecting is as
 *     easy as accepting; the site works the same either way.
 *   · Until a choice is made, nothing optional loads: GA4 (analytics) and the
 *     Meta Pixel (marketing) are rendered only through <ConsentGate>.
 *   · A Global Privacy Control signal is a refusal: no banner, nothing loads,
 *     unless the visitor opens the settings and opts in themselves.
 *   · „Ustawienia cookies” — any link to #ustawienia-cookies, e.g. in every
 *     footer — reopens the settings; withdrawing stops GA4 and the Pixel at
 *     once and deletes their cookies.
 *   · The choice lives in a first-party cookie (12 months) the server can read
 *     too, and is posted to /api/marketing/consent as proof and — for a
 *     signed-in visitor — as the account's choice (what the Conversions API
 *     obeys). A changed banner version asks again.
 *
 * Not shown inside an iframe (the editor's previews render the site in one).
 */

type Ctx = {
  /** null = no choice yet (or a GPC refusal, see `gpc`). */
  consent: Consent | null;
  ready: boolean;
  gpc: boolean;
  analytics: boolean;
  marketing: boolean;
  save: (analytics: boolean, marketing: boolean, source: "banner" | "settings") => void;
  openSettings: () => void;
};

const ConsentContext = createContext<Ctx | null>(null);

export function useConsent(): Ctx {
  const ctx = useContext(ConsentContext);
  if (!ctx) throw new Error("useConsent outside ConsentProvider");
  return ctx;
}

const SYNC_KEY = "ecs_consent_synced";

function setCookie(name: string, value: string, maxAge: number) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${value}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}

/** Delete a cookie on this host and on the registrable domain (where GA and
 *  the Pixel put theirs). */
function dropCookie(name: string) {
  const host = location.hostname;
  const parts = host.split(".");
  const domains = ["", host, `.${host}`, parts.length > 1 ? `.${parts.slice(-2).join(".")}` : ""];
  for (const d of new Set(domains)) {
    document.cookie = `${name}=; Path=/; Max-Age=0${d ? `; Domain=${d}` : ""}`;
  }
}

function dropCookies(match: (name: string) => boolean) {
  for (const part of document.cookie.split(";")) {
    const name = part.split("=")[0]?.trim();
    if (name && match(name)) dropCookie(name);
  }
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
      (Number(c) ^ (Math.random() * 16) >> (Number(c) / 4)).toString(16));
}

function post(body: Record<string, unknown>): Promise<{ ok?: boolean; linked?: boolean } | null> {
  return fetch("/api/marketing/consent", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true,
  }).then((r) => r.json(), () => null).catch(() => null);
}

/** A Supabase session cookie is visible (not httpOnly in @supabase/ssr). */
const signedIn = () => /(?:^|;\s*)sb-[^=]*-auth-token/.test(document.cookie);

declare global {
  interface Window { [key: `ga-disable-${string}`]: boolean | undefined }
}

export function ConsentProvider({ children }: { children: React.ReactNode }) {
  const [consent, setConsent] = useState<Consent | null>(null);
  const [ready, setReady] = useState(false);
  const [gpc, setGpc] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [framed, setFramed] = useState(false);

  useEffect(() => {
    setConsent(currentConsent(readCookie(document.cookie, CONSENT_COOKIE)));
    setGpc((navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true);
    try { setFramed(window.self !== window.top); } catch { setFramed(true); }
    setReady(true);
  }, []);

  // „Ustawienia cookies”: any link to the anchor, on any page.
  useEffect(() => {
    const check = () => {
      if (location.hash === CONSENT_SETTINGS_HASH) {
        setSettingsOpen(true);
        history.replaceState(null, "", location.pathname + location.search);
      }
    };
    // Next's <Link> moves to a bare hash with pushState, which fires no
    // hashchange — so the click itself is caught too.
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (a && a.getAttribute("href")?.endsWith(CONSENT_SETTINGS_HASH)) {
        e.preventDefault();
        setSettingsOpen(true);
      }
    };
    check();
    window.addEventListener("hashchange", check);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", check);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  // A signed-in visitor's choice becomes the account's — once per choice per
  // tab session (a sign-in reloads the page, so it re-links there).
  useEffect(() => {
    if (!consent || framed || !signedIn()) return;
    const key = `${consent.id}.${consent.ts}`;
    try { if (sessionStorage.getItem(SYNC_KEY) === key) return; } catch { /* private mode */ }
    void post({ id: consent.id, version: consent.version, analytics: consent.analytics,
      marketing: consent.marketing, log: false }).then((r) => {
      if (r?.linked) { try { sessionStorage.setItem(SYNC_KEY, key); } catch { /* ignore */ } }
    });
  }, [consent, framed]);

  const save = useCallback((analytics: boolean, marketing: boolean, source: "banner" | "settings") => {
    const next: Consent = {
      version: CONSENT_VERSION, analytics, marketing,
      id: consent?.id ?? newId(), ts: Date.now(),
    };
    setCookie(CONSENT_COOKIE, serializeConsent(next), CONSENT_MAX_AGE_S);
    // V4.03: this choice was made on the text that names Microsoft Clarity —
    // the only kind of analytics consent Clarity starts on (lib/analytics/clarity.ts).
    try {
      if (analytics) localStorage.setItem(CLARITY_NOTICE_KEY, clarityNoticeFor(next));
      else localStorage.removeItem(CLARITY_NOTICE_KEY);
    } catch { /* storage blocked: no note, no Clarity; GA4 unaffected */ }
    if (!analytics) {
      if (GA_MEASUREMENT_ID) window[`ga-disable-${GA_MEASUREMENT_ID}`] = true;
      // + Microsoft Clarity's (V4.01; its recorder is stopped by its own unmount).
      dropCookies((n) => n === "_ga" || n.startsWith("_ga_") || n === "_gid" || n === "_clck" || n === "_clsk");
    } else if (GA_MEASUREMENT_ID) {
      window[`ga-disable-${GA_MEASUREMENT_ID}`] = false;
    }
    if (marketing) {
      // First touch only: an existing note is never overwritten.
      if (!readCookie(document.cookie, ATTR_COOKIE)) {
        const attr = attributionFromUrl(location.href, Date.now());
        if (attr) setCookie(ATTR_COOKIE, serializeAttribution(attr), ATTR_MAX_AGE_S);
      }
    } else {
      const fbq = (window as Window & { fbq?: (...a: unknown[]) => void }).fbq;
      if (typeof fbq === "function") fbq("consent", "revoke");
      dropCookies((n) => n === "_fbp" || n === "_fbc" || n === ATTR_COOKIE);
    }
    setConsent(next);
    setSettingsOpen(false);
    void post({ id: next.id, version: next.version, analytics, marketing, source, log: true }).then((r) => {
      if (r?.linked) { try { sessionStorage.setItem(SYNC_KEY, `${next.id}.${next.ts}`); } catch { /* ignore */ } }
    });
  }, [consent]);

  const value = useMemo<Ctx>(() => ({
    consent, ready, gpc,
    analytics: consent ? consent.analytics : false,
    marketing: consent ? consent.marketing : false,
    save,
    openSettings: () => setSettingsOpen(true),
  }), [consent, ready, gpc, save]);

  const showBanner = ready && !framed && !consent && !gpc && !settingsOpen;

  return (
    <ConsentContext.Provider value={value}>
      {children}
      {showBanner && <ConsentBanner />}
      {ready && !framed && <ConsentSettings open={settingsOpen} onClose={() => setSettingsOpen(false)} />}
    </ConsentContext.Provider>
  );
}

/** Renders its children only with that category's consent. */
export function ConsentGate({ category, children }: { category: "analytics" | "marketing"; children: React.ReactNode }) {
  const c = useConsent();
  return c.ready && c[category] ? <>{children}</> : null;
}

function ConsentBanner() {
  const { t } = useI18n();
  const { save, openSettings } = useConsent();
  /*
    V4.02 — COMPACT. The same three choices, the same policy link, the same
    consent record; less of the screen: on a phone the old card (heading,
    four-line text, three stacked buttons) took 40–50% of the viewport. Now one
    short paragraph and the three buttons in one row (a card bar on desktop).
    The heading is the region's accessible name, not a second line of text.
    Above a visible bottom dock it sits over the dock instead of on it
    (`consent-banner` in globals.css), and always clear of the home indicator.
  */
  return (
    <div role="region" aria-label={t("legal.consent.title")} data-consent-banner
      className="consent-banner fixed inset-x-0 bottom-0 z-[70] px-2.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-4 sm:pb-4">
      <div className="overlay mx-auto w-full max-w-3xl rounded-2xl border border-line p-3 shadow-e3 sm:flex sm:items-center sm:gap-4 sm:p-4">
        <p className="text-[12.5px] leading-snug text-muted sm:min-w-0 sm:flex-1 sm:text-[13px] sm:leading-relaxed">
          <Cookie size={15} aria-hidden className="mr-1.5 hidden align-[-2px] text-accent sm:inline" />
          {t("legal.consent.bodyShort")}{" "}
          <Link href="/polityka-cookies" className="font-medium text-accent underline-offset-2 hover:underline">
            {t("legal.cookiesShort")}
          </Link>
        </p>
        <div className="mt-2.5 grid grid-cols-3 gap-1.5 sm:mt-0 sm:flex sm:shrink-0 sm:gap-2">
          <Button variant="ghost" size="sm" className="max-sm:!px-1.5" onClick={openSettings}>{t("legal.consent.settings")}</Button>
          {/* Reject and accept look alike on purpose: neither is the "easy" one. */}
          <Button variant="secondary" size="sm" className="max-sm:!px-1.5" onClick={() => save(false, false, "banner")}>{t("legal.consent.rejectAll")}</Button>
          <Button variant="secondary" size="sm" className="max-sm:!px-1.5" onClick={() => save(true, true, "banner")}>{t("legal.consent.acceptAll")}</Button>
        </div>
      </div>
    </div>
  );
}

function ConsentSettings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const { consent, gpc, save } = useConsent();
  const [analytics, setAnalytics] = useState(false);
  const [marketing, setMarketing] = useState(false);
  useEffect(() => {
    if (!open) return;
    setAnalytics(consent?.analytics ?? false);
    setMarketing(consent?.marketing ?? false);
  }, [open, consent]);

  const rows: { key: string; title: string; body: string; checked: boolean; onChange?: (v: boolean) => void }[] = [
    { key: "necessary", title: t("legal.consent.necessary"), body: t("legal.consent.necessaryBody"), checked: true },
    { key: "analytics", title: t("legal.consent.analytics"), body: t("legal.consent.analyticsBody"), checked: analytics, onChange: setAnalytics },
    { key: "marketing", title: t("legal.consent.marketing"), body: t("legal.consent.marketingBody"), checked: marketing, onChange: setMarketing },
  ];

  return (
    <Modal open={open} onClose={onClose} title={t("legal.consent.settingsTitle")} wide portal>
      <div className="space-y-4" data-consent-settings>
        <p className="text-[13px] leading-relaxed text-muted">{t("legal.consent.settingsIntro")}</p>
        {gpc && !consent && <p className="rounded-xl bg-sunken/60 px-3 py-2 text-[12px] text-muted">{t("legal.consent.gpc")}</p>}
        {rows.map((r) => (
          <div key={r.key} className="flex items-start justify-between gap-4 border-t border-line pt-4">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-ink">{r.title}</p>
              <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{r.body}</p>
            </div>
            <Switch checked={r.checked} onChange={r.onChange ?? (() => undefined)} label={r.title} disabled={!r.onChange} />
          </div>
        ))}
        <div className="grid grid-cols-1 gap-2 border-t border-line pt-4 sm:flex sm:flex-wrap sm:justify-end">
          <Button variant="secondary" size="sm" onClick={() => save(false, false, "settings")}>{t("legal.consent.rejectAll")}</Button>
          <Button variant="secondary" size="sm" onClick={() => save(true, true, "settings")}>{t("legal.consent.acceptAll")}</Button>
          <Button size="sm" onClick={() => save(analytics, marketing, "settings")}>{t("legal.consent.saveChoice")}</Button>
        </div>
        <p className="text-[11px] leading-relaxed text-faint">
          <Link href="/polityka-cookies" className="underline-offset-2 hover:underline">{t("legal.cookiesShort")}</Link>
          {" · "}
          <Link href="/polityka-prywatnosci" className="underline-offset-2 hover:underline">{t("legal.privacyShort")}</Link>
        </p>
      </div>
    </Modal>
  );
}
