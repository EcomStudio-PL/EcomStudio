/**
 * Security headers are set here so every route — pages, API handlers,
 * static assets — carries them without per-route wiring.
 *
 * The CSP is built from the origins the app ACTUALLY uses:
 *  - connect-src: Supabase (auth, PostgREST, storage uploads/signed URLs)
 *  - img/media:   signed Supabase URLs plus arbitrary https, because the
 *                 admin CMS/media/inspirations accept external https media
 *  - frame-src:   YouTube/Vimeo — the only allowed CMS embeds
 *  - script/style: 'unsafe-inline' is required by Next's bootstrap script
 *                 and next-themes' theme snippet; external script hosts stay
 *                 blocked, which is the attack CSP is here to stop.
 *  - challenges.cloudflare.com: Turnstile on /register — its api.js
 *                 (script-src), the challenge iframe it opens (frame-src)
 *                 and the widget's own verification calls (connect-src).
 *  - Google Analytics 4: gtag.js is fetched from www.googletagmanager.com
 *                 (script-src) and reports to the google-analytics.com
 *                 collectors (connect-src). Those are the two additions and
 *                 nothing else — in particular stats.g.doubleclick.net is NOT
 *                 listed, because it is only needed with Google Signals /
 *                 Ads linking, which this property does not use. If Signals
 *                 is ever switched on in GA, this is the line that has to
 *                 change and the symptom will be blocked requests, not
 *                 silence. `*.google-analytics.com` covers the regional
 *                 collector (region1.…) that an EU property is routed to;
 *                 `*.analytics.google.com` is the measurement-protocol
 *                 endpoint gtag.js falls back to.
 *  - Stripe: the embedded checkout. js.stripe.com serves the SDK (script-src)
 *                 AND the iframes that hold the card fields (frame-src);
 *                 api.stripe.com is what the SDK talks to (connect-src);
 *                 hooks.stripe.com is where 3-D Secure and redirect methods
 *                 such as BLIK and Przelewy24 open their challenge (frame-src).
 *
 *                 WITHOUT THESE FOUR THE PAYMENT SHEET DOES NOT RENDER. Not
 *                 slowly, not degraded — the browser refuses the script and the
 *                 customer sees a loading skeleton forever, with the only
 *                 evidence in a console nobody is looking at. That is precisely
 *                 what production did between the publishable key landing and
 *                 this line: every server-side signal said "ready", and the
 *                 page could not have worked.
 *
 *                 Card data never touches this origin either way — it goes from
 *                 Stripe's iframe to Stripe. Allowing these hosts does not widen
 *                 what GrovBase can read; it lets Stripe's own frame exist.
 *  - Meta Pixel (0194, off until an admin enables it, and only after marketing
 *                 cookie consent): fbevents.js from connect.facebook.net
 *                 (script-src) reporting to www.facebook.com/tr (connect-src;
 *                 its image fallback is covered by img-src https:).
 * Realtime websockets are not used (no .channel() anywhere), so no wss:.
 */
/**
 * Microsoft Clarity (V4.01): its hosts are allowed ONLY when a project id is
 * configured at build time — with no id the policy is exactly what it was.
 * The tag comes from www.clarity.ms and loads its recorder from
 * scripts.clarity.ms; uploads go to a sharded <letter>.clarity.ms host chosen
 * at run time, which is the one place a wildcard is unavoidable.
 * V4.03 (measured): Clarity's tag also requests c.clarity.ms/c.gif and
 * c.bing.com/c.gif (Microsoft's MUID sync) even with ad storage denied — in
 * every consent variant tried. They are images, already covered by
 * `img-src https:`, and happen only after the analytics consent that names
 * Clarity; nothing is added here for them.
 */
const clarityOn = /^[a-z0-9]{6,20}$/i.test((process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID ?? "").trim());
const clarityScript = clarityOn ? " https://www.clarity.ms https://scripts.clarity.ms" : "";
const clarityConnect = clarityOn ? " https://*.clarity.ms" : "";

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://www.googletagmanager.com https://js.stripe.com https://connect.facebook.net${clarityScript}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https://*.supabase.co https://challenges.cloudflare.com https://www.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://api.stripe.com https://connect.facebook.net https://www.facebook.com${clarityConnect}`,
  // 'self' is here for the CMS builder: the page preview is this app's own
  // preview route in an iframe, which is the only way a preview can answer a
  // media query the way a real 375px phone does. A container scaled with a
  // transform looks right and lies — it still reports the desktop viewport.
  "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://challenges.cloudflare.com https://js.stripe.com https://hooks.stripe.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // SAME-ORIGIN, not 'none'. Clickjacking is a CROSS-origin attack: another
  // site framing ours and stealing a click. That is still refused. What is now
  // allowed is GrovBase framing GrovBase, which is the builder previewing a
  // page, and carries none of that risk. A custom-code block runs in a
  // sandboxed frame with no same-origin access and is unaffected either way.
  "frame-ancestors 'self'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Paired with frame-ancestors above: third-party framing stays refused.
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  // `payment=()` USED TO BE HERE, AND IT WOULD HAVE KILLED THE WALLETS.
  //
  // That directive switches off the Payment Request API for every origin
  // INCLUDING this one — and the Payment Request API is exactly what Apple Pay
  // and Google Pay run on inside Stripe's Express Checkout Element. Cards would
  // have carried on working, so nothing would have looked broken; the wallet
  // buttons would simply never have appeared, on every device, forever, with no
  // error anywhere. Apple Pay is switched ON in the Stripe account, so this was
  // a paid-for feature disabled by a header.
  //
  // It is now granted to this origin and to Stripe's frame, and to nothing
  // else. That is narrower than the common `payment=*` and it is the whole of
  // what the checkout needs. camera, microphone and geolocation stay fully off.
  { key: "Permissions-Policy", value: 'camera=(), microphone=(), geolocation=(), payment=(self "https://js.stripe.com")' },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "Content-Security-Policy", value: csp },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    /*
      AVIF FIRST, THEN WEBP. Next's default is WebP only. The launch page's
      hero artwork is the largest file on the front door, and AVIF carries the
      same picture in roughly half the bytes; a browser that cannot read AVIF
      says so in its Accept header and gets the WebP, so nobody is worse off.
      Encoding AVIF costs more CPU on the first request per size — paid once,
      then the optimiser's cache serves it.
    */
    formats: ['image/avif', 'image/webp'],
    /*
      THE OPTIMISER FETCHES WHATEVER THIS ALLOWS (P1-32).

      `*.supabase.co` is every Supabase project in the world, not ours. Next's
      image route takes an arbitrary `url` query parameter and fetches it
      server-side, so a permissive pattern turns /_next/image into an open
      proxy for that entire domain: anyone can have our deployment fetch and
      cache a stranger's project, on our bandwidth and behind our IP.

      Narrowed to the one project this deployment actually reads from, and
      derived rather than written out, so a preview or a development
      deployment allows ITS OWN project and no other. On production it
      resolves to exactly the host the app already used, so no image that
      renders today stops rendering.

      THE PATH IS DELIBERATELY NOT PINNED. Pinning
      /storage/v1/object/public/** would be tighter and is wrong here: most of
      what this app renders is a SIGNED url under /storage/v1/object/sign/,
      because generated work is private. The two prefixes would have to be
      listed exactly, and a third one nobody remembered would break the
      Library silently. Narrowing the host is what closes the finding — the
      proxy could reach every Supabase project in the world; now it reaches
      one, whose contents we serve anyway.
    */
    remotePatterns: [{
      protocol: 'https',
      // The fallback matches lib/supabase/config.ts's — the DEVELOPMENT
      // project — so a bare local build allows the host the app would
      // actually read from. Production sets the variable, so the derived
      // value there is production's own host and nothing changes.
      hostname: new URL(process.env.NEXT_PUBLIC_SUPABASE_URL
        ?? 'https://ezyhwkcrrysanbcbkzsq.supabase.co').hostname,
    }],
  },
  // sharp ships prebuilt native binaries; bundling it breaks the .node loads.
  // imapflow and mailparser reach for their encodings and TLS pieces through
  // dynamic requires the bundler cannot follow, so they stay external too —
  // bundled, they fail at runtime on the first IMAP connection.
  // pdfkit (the legal documents' PDFs) finds its own files at runtime relative
  // to where it is installed (createRequire for its standard fonts, a URL for
  // its colour profile); bundled, those lookups point nowhere.
  serverExternalPackages: ['sharp', 'imapflow', 'mailparser', 'pdfkit'],
  // THE TRIAL WATERMARK IS READ FROM DISK, NOT SERVED. Its PNG sits next to
  // the module that loads it (lib/server/trial-watermark/asset.ts), outside
  // public/, and is read with fs at a path built at runtime — which the file
  // tracer cannot follow. Without this line no serverless function would carry
  // it, every trial image would fail its asset check and be refused (never
  // delivered clean). '/**' because every producer route can reach it.
  outputFileTracingIncludes: {
    '/**': ['./lib/server/trial-watermark/assets/*.png'],
    // THE LEGAL PDFs' FONTS, the same way: Inter TTFs (and their OFL licence)
    // read from disk by lib/server/legal/pdf.ts, needed by the four PDF routes.
    '/regulamin/pdf': ['./lib/server/legal/fonts/*'],
    '/polityka-prywatnosci/pdf': ['./lib/server/legal/fonts/*'],
    '/polityka-cookies/pdf': ['./lib/server/legal/fonts/*'],
    '/umowa-powierzenia-danych/pdf': ['./lib/server/legal/fonts/*'],
  },
  experimental: {
    // Replying with an attachment posts the file through a server action, and
    // the 1MB default rejects anything past a screenshot. 4.5mb is where Vercel
    // itself stops a serverless request body, so accepting more here would only
    // trade the action's own "attachment too large" for an opaque platform 413.
    serverActions: { bodySizeLimit: '4.5mb' },
    // THE BUILD WAS RUNNING OUT OF MEMORY ON VERCEL. Several deployments died
    // with "out_of_memory" in `next build` (the webpack worker SIGKILLed) and
    // passed on a retry of the same commit — the compile sits at the build
    // container's ceiling. This lowers webpack's peak memory (string interning,
    // no dual string-buffer caching) and changes nothing in what is built.
    webpackMemoryOptimizations: true,
  },
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      // The double opt-in landing: noindex as a HEADER too. Its <meta> is
      // streamed with the page body (dynamic metadata), where a crawler that
      // reads only <head> would miss it.
      { source: "/potwierdz-zapis", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
    ];
  },
  // THE CENNIK HAS ONE ADDRESS: /plany. The old /cennik (a never-published
  // CMS draft, so a 404 today) answers 308 there — permanent, method-keeping,
  // and before the middleware, so it cannot be shadowed by a CMS row.
  async redirects() {
    return [
      { source: "/cennik", destination: "/plany", permanent: true },
      // PACKSHOT (formerly Retusz zdjęć) moved to /narzedzia/packshot: the old
      // address answers 301 (Moved Permanently, as the premiere asks), with
      // its query string, before the middleware — so a bookmark, a link in an
      // e-mail or a search result lands on the same tool.
      { source: "/retusz", destination: "/narzedzia/packshot", statusCode: 301 },
      // GROVNEWS IS THE FREE PUBLIC BLOG (03.12.2026): the old members-only
      // feed and its articles answer 308 at /blog, before the middleware's
      // sign-in gate. An article keeps its slug; a post whose public version
      // has its own address is forwarded once more by /blog/[slug].
      { source: "/grovnews", destination: "/blog", permanent: true },
      { source: "/grovnews/:slug", destination: "/blog/:slug", permanent: true },
    ];
  },
};
export default nextConfig;
