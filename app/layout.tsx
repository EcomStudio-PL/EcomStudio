import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
// The fontsource faces (Inter, Space Grotesk), generated into one file with
// the Polish letters split off the 85 KB latin-ext file (V4.02,
// scripts/subset-fonts.py) — same files, descriptors and look.
import "./fonts/fonts.css";
import { ThemeProvider } from "next-themes";
import { ThemeColorSync } from "@/components/layout/theme-color-sync";
import { AppToaster } from "@/components/ui/toaster";
import { I18nProvider } from "@/lib/i18n/provider";
import { getScopedDictionary } from "@/lib/i18n/server";
import { SITE_ORIGIN } from "@/lib/site";
import { AuthModalMount } from "@/components/auth/auth-modal-mount";
import { ViewportLock } from "@/components/layout/viewport-lock";
import { GoogleAnalytics } from "@/components/analytics/google-analytics";
import { Clarity } from "@/components/analytics/clarity";
import { ConsentGate, ConsentProvider } from "@/components/marketing/consent";
import { MetaPixel } from "@/components/marketing/meta-pixel";
import { metaPixelConfig } from "@/lib/server/meta/public-config";
import { IceGate } from "@/components/ice/ice-gate";
import { iceCookies } from "@/lib/server/ice/session";
import "./globals.css";

export const metadata: Metadata = {
  // Every relative URL in metadata — canonical tags, OG images, the sitemap
  // reference — is resolved against this, so the app describes itself with
  // one host instead of whichever one served the request.
  metadataBase: SITE_ORIGIN,
  title: { default: "GrovBase", template: "%s · GrovBase" },
  description: "Professional e-commerce product content, faster.",
  applicationName: "GrovBase",
  appleWebApp: { capable: true, title: "GrovBase", statusBarStyle: "black-translucent" },
  /**
   * THE TAB ICON — and why it is declared HERE and nowhere else.
   *
   * Setting `icons` in metadata REPLACES Next's file conventions: with only
   * `apple` listed, `app/icon.png` existed in the repo and was served at
   * /icon.png, but no `<link rel="icon">` was ever emitted and /favicon.ico
   * answered 404 — measured on production, not assumed. Every GrovBase tab
   * therefore showed the browser's blank placeholder.
   *
   * So the whole set is declared in this one object, and every file it names
   * is cut from the official master `public/brand/app-icon.png` by
   * `scripts/make-favicon.mjs` — the same artwork as the PWA and the Apple
   * icon, downscaled, never redrawn.
   *
   * `/favicon.ico` carries 16/32/48 for the browsers (and bookmark managers,
   * feed readers, link unfurlers) that ask for it by name before reading any
   * markup. The PNGs are what a modern browser picks up; both are the
   * gradient app icon, which stays legible on a light and a dark tab strip
   * without a box drawn around it.
   *
   * `?v=5` is this repo's icon generation, already on the Apple icon and on
   * every entry in `app/manifest.ts`; the new URLs join it so one bump moves
   * the whole set the next time the artwork changes. The FILE still sits at
   * a bare /favicon.ico, which is what a browser asks for on its own.
   */
  icons: {
    icon: [
      { url: "/favicon.ico?v=5", sizes: "48x48 32x32 16x16", type: "image/x-icon" },
      { url: "/icons/icon-32.png?v=5", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-16.png?v=5", sizes: "16x16", type: "image/png" },
    ],
    apple: "/icons/apple-touch-icon.png?v=5",
  },
  formatDetection: { telephone: false },
  // Deliberately no `url` here: it would be inherited by every route and each
  // page would announce itself as the homepage. Pages that are actually
  // public set their own canonical and og:url.
  openGraph: {
    siteName: "GrovBase",
    type: "website",
  },
  twitter: { card: "summary_large_image" },
};
/**
 * THE APP IS FIXED AT 1:1 ON A TOUCH DEVICE.
 *
 * GrovBase is a tool, not a document: a seller comparing a generation against
 * their reference photo double-taps a card and the whole interface jumps to
 * 180%, with the header off the top and the dock off the bottom. A native app
 * would never do that, so neither does this.
 *
 * ONE declaration, here. Next.js renders the single `<meta name="viewport">`
 * from this export — hand-writing another one in a `<head>` would leave two
 * tags fighting, and which one wins is browser-dependent.
 *
 * `maximumScale` + `userScalable` are honoured by Chrome and Firefox on
 * Android, and by iOS when the app runs from the home screen. Mobile SAFARI IN
 * A TAB DELIBERATELY IGNORES BOTH (it has since iOS 10, as an accessibility
 * decision), so on an iPhone or iPad these two lines do nothing on their own —
 * `touch-action: manipulation` in globals.css stops the double tap there, and
 * `components/layout/viewport-lock.tsx` stops the pinch.
 *
 * The cost is real and worth naming: WCAG 1.4.4 asks that a page survive 200%
 * zoom, and this removes browser zoom as the way to get it on a phone. What
 * replaces it is the OS — system text size still reflows the app (nothing here
 * pins a px font to the root), Zoom / Magnifier still magnifies the screen, and
 * every field stays at 16px so nothing is small by default.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  // The theme is the visitor's choice, never the system's (04.12.2026): the
  // bar starts light like the page, and ThemeColorSync repaints it for a
  // visitor who chose dark.
  themeColor: "#FFF8FD",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // ONLY WHAT THE PUBLIC PAGES RENDER. This provider wraps every document
  // GrovBase serves, so whatever it receives is inlined into the HTML of the
  // landing page, the terms of service and the CMS pages alike. The signed-in
  // app and /admin add their own namespaces from their own layouts — see
  // lib/i18n/scopes.ts.
  const { locale, dict } = await getScopedDictionary("root");
  // The visual editor's launcher is looked for only when the browser carries
  // one of its cookies (an admin's) — a visitor's page is rendered exactly as
  // before, with no auth call and no editor code.
  const ice = await iceCookies();
  // Meta Pixel (0194): null unless production + switched on by an admin.
  const metaPixel = await metaPixelConfig();
  return (
    <html lang={locale} suppressHydrationWarning>
      <body className="font-sans">
        {/* Where the public footer's "Na górę" (href="#top") lands: an empty,
            focusable anchor, so the page scrolls up AND keyboard focus moves
            with it — the next Tab is the first link of the header. */}
        <div id="top" tabIndex={-1} className="outline-none" />
        {/* Renders nothing. Cancels iOS Safari's pinch, which is the one part
            of the 1:1 lock the viewport meta cannot do — see the file. */}
        <ViewportLock />
        {/* LIGHT BY DEFAULT (04.12.2026): no saved choice → light; a saved
            "light" / "dark" is kept; a legacy "system" or anything else → light
            (`value` maps it to the light class before paint — next-themes'
            own blocking script, no flash); the system's setting never
            applies. A choice is saved only when the visitor makes one. */}
        <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} themes={["light", "dark"]}
          value={{ light: "light", dark: "dark", system: "light" }}>
          <ThemeColorSync />
          <I18nProvider locale={locale} dict={dict}>
            {/* One dialog for the whole site: `?auth=` opens sign-in, sign-up
                or password recovery OVER the page the visitor is reading,
                whichever page that is. It WRAPS the page because the links
                that open it live inside the page — and opening has to be a
                state change, not a navigation. */}
            {/* COOKIE CONSENT (05.12.2026): the banner + „Ustawienia cookies”.
                It wraps the page so any component can read the choice; GA4
                and the Meta Pixel below load ONLY through its gates. */}
            <ConsentProvider>
            <AuthModalMount>{children}</AuthModalMount>
            {/* One toaster for the whole app. Bottom-centred and, on a phone,
                lifted clear of the dock — see components/ui/toaster.tsx. */}
            <AppToaster />
            {/* GA4 — only after an ANALYTICS consent (Polityka cookies: the
                script is not loaded before it). Without
                NEXT_PUBLIC_GOOGLE_ANALYTICS_ID it emits nothing either. */}
            <ConsentGate category="analytics"><GoogleAnalytics /></ConsentGate>
            {/* Microsoft Clarity (V4.01) — the same analytics consent, public
                marketing pages only; nothing without
                NEXT_PUBLIC_CLARITY_PROJECT_ID (components/analytics/clarity.tsx). */}
            <ConsentGate category="analytics"><Clarity /></ConsentGate>
            {/* Meta Pixel — only after a MARKETING consent, on production,
                while an admin has the integration on. */}
            {metaPixel && <ConsentGate category="marketing"><MetaPixel config={metaPixel} /></ConsentGate>}
            {(ice.hint || ice.edits.length > 0) && (
              <Suspense fallback={null}>
                <IceGate />
              </Suspense>
            )}
            </ConsentProvider>
          </I18nProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
