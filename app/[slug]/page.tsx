import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getDictionary } from "@/lib/i18n/server";
import { makeT } from "@/lib/i18n/t";
import { promoIsOpen } from "@/lib/cms";
import { BlockRenderer, renderContext } from "@/components/cms/blocks";
import {
  AnnouncementBar, MinimalFooter, MinimalHeader, SiteHeader, SiteFooter,
} from "@/components/cms/site-shell";
import { normalizeTarget } from "@/lib/server/redirects";
import {
  getGlobalSections, getNavPages, getPublicSite, getPublishedPage,
} from "@/lib/server/public-site";
import { collectMediaUrls, loadMediaIndex } from "@/lib/server/cms-media";
import { loadLiveData } from "@/lib/server/cms-data";
import { getPlatformAccess } from "@/lib/server/platform-access";
import { pageMetadata, RESERVED_SLUGS } from "@/lib/server/cms-page";
import { PublicSellerHome } from "@/components/seller-home/public-home";
import { guestPreviewActive } from "@/lib/server/public-tools-flag";
import { getActiveHomepage } from "@/lib/server/homepage";
import { loadSlots } from "@/lib/server/media-slots";
import { isContactPageType, topicFromParam } from "@/lib/contact-page";
import { ABOUT_SLOT, blockSlotKeys, isAboutType, startCta } from "@/lib/about-page";
import { isFaqPageType } from "@/lib/faq";
import { faqTargetsOf, getFaqPages } from "@/lib/server/faq";
import { faqChannelsOf } from "@/lib/server/faq-page";
import { PUBLIC_CATALOGUE_ALIAS, PUBLIC_CATALOGUE_PATH } from "@/lib/public-tools";
import { publicCatalogueOpen } from "@/lib/server/public-tools-flag";
import { isAppInfoGroup } from "@/lib/info-pages";
import { AppChrome, infoPageViewer } from "@/components/layout/app-chrome";

/**
 * EVERY OTHER PUBLIC PAGE.
 *
 * Static routes win over this one in Next's matcher, so /login, /admin, /api
 * and the legal pages keep their own handlers; what reaches here is a slug an
 * admin created in the CMS. Only a PUBLISHED page renders — a draft is not
 * "coming soon" to a visitor, it simply is not there yet.
 *
 * The page itself is read through a tagged cache and the payload is assembled
 * in ONE pass: the blocks, the images' metadata and the live product data are
 * three queries for a whole page, not three per section.
 */

type Params = { params: Promise<{ slug: string }> };
type PageProps = Params & { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  if (RESERVED_SLUGS.has(slug)) return {};
  // Forwarded to the app catalogue (below): it names that one address.
  if (slug === PUBLIC_CATALOGUE_ALIAS && (await publicCatalogueOpen())) {
    return { alternates: { canonical: PUBLIC_CATALOGUE_PATH } };
  }
  const supabase = await createClient();
  const page = await getPublishedPage(supabase, slug);
  // A launch page answers "/" through the homepage switch and 404s here, so
  // it must not advertise a title or a canonical for a URL that does not exist.
  if (!page || page.kind === "launch") return {};
  // The flagged `app` page forwards to "/" (below). Its metadata, if a crawler
  // ever reads it before the redirect, names "/" as the one address.
  if (page.kind === "app" && (await getActiveHomepage())?.slug === slug) {
    return { alternates: { canonical: "/" } };
  }
  const { locale } = await getDictionary();
  const meta = pageMetadata(page, locale, `/${slug}`);
  // O NAS V2: the share image is the page's own slot ("Edytuj stronę" → the
  // hero's elements), else the page's SEO image, else GrovBase's default.
  if (page.blocks.some((b) => b.visible && isAboutType(b.type))) {
    const og = (await loadSlots(supabase, [ABOUT_SLOT.og])).get(ABOUT_SLOT.og);
    const fromSlot = og && og.mediaType === "image" ? og.desktop : null;
    const image = fromSlot
      ? { url: fromSlot, ...(og?.desktopWidth && og?.desktopHeight ? { width: og.desktopWidth, height: og.desktopHeight } : {}) }
      : meta.openGraph?.images ? null : { url: "/launch/og.jpg", width: 1200, height: 630 };
    if (image) {
      return {
        ...meta,
        openGraph: { ...meta.openGraph, images: [image] },
        twitter: { ...meta.twitter, card: "summary_large_image", images: [image.url] },
      };
    }
  }
  return meta;
}

export default async function CmsPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  if (RESERVED_SLUGS.has(slug)) notFound();

  // PUBLIC TOOLS V1 — ONE CATALOGUE. While the app catalogue is a visitor's
  // page (the switch on, or an admin's "Podgląd jako gość"), /narzedzia is
  // that catalogue: the same cards, pictures and order a signed-in customer
  // sees at /tools, not the CMS page's simpler tiles. 307 — the switch can be
  // turned off again, and /narzedzia then shows its CMS page, kept as it is.
  if (slug === PUBLIC_CATALOGUE_ALIAS && (await publicCatalogueOpen())) {
    redirect(withQuery(PUBLIC_CATALOGUE_PATH, await searchParams));
  }

  const supabase = await createClient();
  const [page, access, { data: { user } }] = await Promise.all([
    getPublishedPage(supabase, slug),
    getPlatformAccess(supabase),
    supabase.auth.getUser(),
  ]);

  // THE HOME / START, AT ITS OWN SLUG.
  //
  // An `app` page has no authored blocks — its content is the tool registry —
  // so the "no blocks is a 404" rule below would delete it. It renders here as
  // well as at "/" for one reason: an operator has to be able to LOOK at it
  // before deciding to make it the front door, and a preview that only exists
  // behind a flag you have to flip first is not a preview.
  //
  // ONCE IT IS THE FRONT DOOR, THIS ADDRESS FORWARDS THERE. Admin → Strony WWW
  // flags the page (cms_pages.is_homepage) and "/" starts rendering it; from
  // that moment /start would be a second URL serving the identical page, which
  // is exactly the duplicate a search engine should never be shown. The answer
  // comes from getActiveHomepage() — the one resolver "/" itself uses, cleared
  // by the same cache tag when the flag moves — so the two can never disagree.
  // 307, not 308: the flag can move back (to the launch page, say), and a
  // browser that cached a permanent redirect would keep sending people to "/".
  // The query string travels with it — a campaign's utm_* and the sign-in
  // dialog's own ?auth=…&next=… must not be dropped on the way.
  // 04.12.2026: the page itself is the customer's Start (SellerHomeView) —
  // a visitor's copy here, and a signed-in customer goes to /home, which is
  // the same page with their account in it (see app/page.tsx).
  if (page?.kind === "app") {
    if ((await getActiveHomepage())?.slug === slug) redirect(withQuery("/", await searchParams));
    const asGuest = user ? await guestPreviewActive() : false;
    if (user && !asGuest) redirect("/home");
    return <PublicSellerHome preview={asGuest} />;
  }

  const visible = page?.blocks.filter((b) => b.visible) ?? [];
  // Nothing to show is a 404, not an empty shell with a header and a footer.
  if (!page || page.kind === "launch" || visible.length === 0) notFound();

  // A CAMPAIGN THAT IS OVER IS NOT A PAGE ANY MORE. An expired offer left up
  // and still buyable is the one failure mode of a promotion page, so the
  // window is enforced on the render, not on a cron job somebody forgets to
  // run. Only pages that declared `active` have a window at all.
  if (!promoIsOpen(page.promo)) {
    const after = normalizeTarget(page.promo?.afterEndRedirect ?? "");
    // No destination set means the campaign simply ceases to exist — better a
    // 404 than a live page selling a price that has expired.
    if (after) redirect(after);
    notFound();
  }

  const { dict, locale } = await getDictionary();
  const t = makeT(dict);

  // O NAS V2: the about sections' pictures are media slots — one read for the
  // page, and none at all on a page without those sections.
  const aboutKeys = visible.flatMap((b) => blockSlotKeys(b.type, b.content));
  const hasAbout = visible.some((b) => isAboutType(b.type));
  const [media, data, global, nav, site, slots, home] = await Promise.all([
    loadMediaIndex(supabase, collectMediaUrls(visible)),
    loadLiveData(supabase, new Set(visible.map((b) => b.type))),
    getGlobalSections(),
    getNavPages(),
    getPublicSite(supabase),
    aboutKeys.length > 0 ? loadSlots(supabase, aboutKeys) : Promise.resolve(undefined),
    hasAbout ? getActiveHomepage() : Promise.resolve(null),
  ]);
  const start = hasAbout
    ? startCta({
      signedIn: Boolean(user), allowSignup: access.allowSignup, showAuth: access.showAuthEntry,
      waitlist: access.waitlistEnabled, launchHome: home?.kind === "launch",
    })
    : undefined;

  // KONTAKT V2: the topic a link asked for (?temat=problem, from the
  // footer's "Zgłoś błąd") and a signed-in customer's own address. Read per
  // request — never inside the cached page — and only for that section.
  const contact = visible.some((b) => isContactPageType(b.type))
    ? { topic: topicFromParam((await searchParams).temat), email: user?.email ?? "" }
    : undefined;

  // FAQ V1: the base's questions, for /faq, O nas' about_faq and the Kontakt
  // FAQ links — one cached read for the page, none on a page without them.
  const needsFaq = visible.some((b) => isFaqPageType(b.type) || b.type === "about_faq" || isContactPageType(b.type));
  const [faq, faqChannels] = await Promise.all([
    needsFaq ? getFaqPages(locale) : Promise.resolve(undefined),
    visible.some((b) => isFaqPageType(b.type)) ? faqChannelsOf(supabase, site) : Promise.resolve(undefined),
  ]);

  const shell = {
    global, nav, site, locale, t,
    showAuth: access.showAuthEntry,
    signedIn: Boolean(user),
  };

  const content = (
    <BlockRenderer
      blocks={visible}
      ctx={renderContext({
        locale, t, media, data, showAuth: access.showAuthEntry, signedIn: Boolean(user), slots, start,
        site: faq ? { ...site, faq: faqTargetsOf(faq) } : site, contact, faq, faqChannels,
      })}
    />
  );

  // AN INFORMATIONAL PAGE, READ BY A SIGNED-IN CUSTOMER: the same content,
  // inside the app — its header and navigation instead of the public site's
  // (lib/info-pages.ts decides which pages; the verified session decides who).
  // The page's own footer setting still applies under the content.
  const group = nav.find((p) => p.slug === slug)?.navGroup ?? null;
  const viewer = isAppInfoGroup(group) ? await infoPageViewer(supabase, user) : null;
  if (viewer) {
    return (
      <AppChrome supabase={supabase} user={viewer.user} profile={viewer.profile} workspace={viewer.workspace} variant="page"
        footer={page.footerMode === "global" ? <SiteFooter {...shell} /> : page.footerMode === "minimal" ? <MinimalFooter t={t} /> : null}>
        {content}
      </AppChrome>
    );
  }

  // WHAT THE PAGE WEARS IS THE PAGE'S OWN SETTING. `global` is the site's
  // chrome, `minimal` is the brand alone, `none` is nothing — and the
  // announcement bar belongs to the site's chrome, so it goes with it.
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      {page.headerMode === "global" && <AnnouncementBar global={global} locale={locale} />}
      {page.headerMode === "global" && <SiteHeader {...shell} />}
      {page.headerMode === "minimal" && <MinimalHeader />}
      <main className="flex-1">{content}</main>
      {page.footerMode === "global" && <SiteFooter {...shell} />}
      {page.footerMode === "minimal" && <MinimalFooter t={t} />}
    </div>
  );
}

/** `path` with the request's query string carried over, verbatim and in order. */
function withQuery(path: string, query: Record<string, string | string[] | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) qs.append(key, v);
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}
