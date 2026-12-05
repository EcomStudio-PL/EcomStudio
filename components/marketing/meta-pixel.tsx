"use client";
import { Suspense, useEffect, useRef } from "react";
import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";
import {
  browserEventPrefix, isTrackablePath, sanitizeEventPath, viewContentFor, type MetaBrowserEvent,
} from "@/lib/marketing/meta-events";

/**
 * META PIXEL (05.12.2026, 0194) — rendered by the root layout ONLY inside
 * <ConsentGate category="marketing">, only on production and only while the
 * admin has the integration on (meta_public_config; null in test mode).
 *
 *   · ONE init per document: a module-level flag survives remounts, React's
 *     double effects and client navigations.
 *   · `autoConfig: false` — the Pixel collects NO automatic events, button
 *     clicks or page metadata, and NO form fields (no automatic advanced
 *     matching). Only the events below, by name.
 *   · PageView on every address the router settles on (Next.js navigates
 *     without reloads, so the Pixel's own load-time PageView is not used),
 *     ViewContent on a tool or pricing page. Each gets an event_id and is
 *     posted to /api/marketing/meta, which sends the same name + id through
 *     the Conversions API — Meta keeps one.
 *   · The admin panel, auth, API and preview paths are never tracked; the
 *     reported path has identifiers masked and no query string.
 */

export type MetaPixelConfig = { pixel_id: string; page_view: boolean; view_content: boolean };

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void; queue: unknown[]; loaded: boolean; version: string; push: unknown;
};
declare global {
  interface Window { fbq?: Fbq; _fbq?: Fbq }
}

let initialisedFor: string | null = null;

/** Meta's own stub (`fbq` queues until fbevents.js arrives), created from
 *  React so an event can never fire into a function that does not exist yet. */
function fbqFor(pixelId: string): Fbq {
  if (!window.fbq) {
    const n = function (...args: unknown[]) {
      if (n.callMethod) n.callMethod(...args); else n.queue.push(args);
    } as Fbq;
    n.push = n; n.loaded = true; n.version = "2.0"; n.queue = [];
    window.fbq = n;
    if (!window._fbq) window._fbq = n;
  }
  if (initialisedFor !== pixelId) {
    initialisedFor = pixelId;
    window.fbq("set", "autoConfig", false, pixelId);
    window.fbq("consent", "grant");
    window.fbq("init", pixelId);
  }
  return window.fbq;
}

function newEventId(name: MetaBrowserEvent): string {
  const r = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${browserEventPrefix(name)}:${r}`;
}

function relay(event: MetaBrowserEvent, id: string, path: string) {
  void fetch("/api/marketing/meta", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, id, path }), keepalive: true,
  }).catch(() => undefined);
}

export function MetaPixel({ config }: { config: MetaPixelConfig }) {
  return (
    <>
      <Script id="meta-fbevents" src="https://connect.facebook.net/en_US/fbevents.js" strategy="afterInteractive" />
      <Suspense fallback={null}>
        <Track config={config} />
      </Suspense>
    </>
  );
}

function Track({ config }: { config: MetaPixelConfig }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname || !isTrackablePath(pathname)) return;
    // The router can re-render with the same address; one event per address.
    const key = `${pathname}?${search?.toString() ?? ""}`;
    if (last.current === key) return;
    last.current = key;
    const fbq = fbqFor(config.pixel_id);
    const path = sanitizeEventPath(pathname);
    if (config.page_view) {
      const id = newEventId("PageView");
      fbq("track", "PageView", {}, { eventID: id });
      relay("PageView", id, path);
    }
    const content = config.view_content ? viewContentFor(pathname) : null;
    if (content) {
      const id = newEventId("ViewContent");
      fbq("track", "ViewContent", { content_ids: [content], content_type: "product", content_name: content }, { eventID: id });
      relay("ViewContent", id, path);
    }
  }, [pathname, search, config]);

  return null;
}
