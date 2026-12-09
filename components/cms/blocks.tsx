import { CmsLink as Link } from "@/components/cms/link";
import { ArrowUpRight, Check, Clock, Gift, Mail, Minus, Quote, ShieldCheck, Sparkles } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { CmsBlock, CmsBlockContent, CmsItem } from "@/lib/cms";
import { lt, safeUrl, sectionIsLive, videoEmbedUrl, PINNED_SECTIONS } from "@/lib/cms";
import { isAboutType, type StartCta } from "@/lib/about-page";
import type { SlotMap } from "@/lib/server/media-slots";
import { renderAboutBlock } from "./about-sections";
import { isContactPageType, type ContactSite, type TicketTopic } from "@/lib/contact-page";
import { renderContactPage } from "./contact-page";
import { renderFaqPage, type FaqChannels } from "@/components/faq/faq-page";
import { isFaqPageType } from "@/lib/faq";
import type { FaqPages } from "@/lib/server/faq";
import { resolveStyle } from "@/lib/cms-style";
import { sanitizeRichText, sanitizeHtml } from "@/lib/cms-sanitize";
import { cmsIcon } from "@/lib/cms-icons";
import { cn, formatCredits, formatPrice } from "@/lib/utils";
import { EMPTY_LIVE_DATA, type CmsLiveData } from "@/lib/server/cms-data";
import { metaFor, type MediaIndex } from "@/lib/server/cms-media";
import { Reveal, BeforeAfter, LazyVideo } from "./widgets";
import { Countdown } from "./countdown";
import { CmsImage } from "./cms-image";
import { CustomBlock } from "./custom-block";
import { CmsForm } from "./cms-form";
import { LegalText } from "@/components/legal/legal-text";
import { legalViewFor, readLegalDoc, type LegalDocContent } from "@/lib/legal/content";

/**
 * THE PUBLIC RENDERER.
 *
 * This is the file a visitor's browser is actually paying for, so it is
 * deliberately the SMALL half of the CMS. None of the builder is reachable
 * from here: no drag-and-drop, no code editor, no device frame, no admin
 * dependency. A section is a switch statement and some markup.
 *
 * Three rules hold for every branch below.
 *
 *   STRUCTURED DATA GOES THROUGH REACT, which escapes it. The only two places
 *   markup is printed are `rich_text` and `custom_code`, and both pass through
 *   the allowlist in lib/cms-sanitize.ts first.
 *
 *   ONE BROKEN SECTION IS NOT A BROKEN PAGE. Each section renders inside its
 *   own try/catch: on the public site a section that throws is skipped and the
 *   other twenty-nine still render; in the admin preview the same failure is
 *   shown, because the person looking at it is the person who can fix it.
 *
 *   NOTHING HERE KNOWS ABOUT THE DASHBOARD. These components are imported by
 *   the public routes only. The signed-in app and the admin panel have their
 *   own layouts and are not reachable from any style or script in a section.
 */

export type CmsT = (key: string, vars?: Record<string, string | number>) => string;

export type RenderContext = {
  locale: string;
  t: CmsT;
  /** Image dimensions and derivatives, resolved once per page. */
  media: MediaIndex;
  /** Tool registry, model list and plan table, for the live sections. */
  data: CmsLiveData;
  /** Admin preview: show broken sections instead of hiding them. */
  admin?: boolean;
  /** The builder's DRAFT preview (/podglad): drawn in the admin's interface
   *  language, which is not the language being edited — so a legal document
   *  whose language is not active yet shows its Polish draft, with a note,
   *  instead of the visitors' "coming soon" (LegalDocSection). */
  draftPreview?: boolean;
  /** Whether the auth CTAs should be offered at all (pre-launch they are not). */
  showAuth?: boolean;
  /** Decides which sections an "only for logged-out visitors" rule keeps. */
  signedIn?: boolean;
  /** O nas V2: the page's resolved media slots (lib/about-page.ts). */
  slots?: SlotMap;
  /** O nas V2: where "Zacznij za darmo" leads right now. */
  start?: StartCta;
  /** Kontakt V2: the social profiles the site's settings name (a channel
   *  card without a link of its own uses them). */
  site?: ContactSite;
  /** Kontakt V2: the topic `?temat=` asked for, and a signed-in customer's
   *  own address to start the form with. */
  contact?: { topic: TicketTopic | null; email: string };
  /** FAQ V1: the FAQ base's questions per page (lib/server/faq.ts), for the
   *  /faq section and O nas' about_faq. */
  faq?: FaqPages;
  /** FAQ V1: the /faq closing tile's extra buttons — only the Instagram and
   *  Messenger addresses really configured on the Kontakt page. */
  faqChannels?: FaqChannels;
};

export function BlockRenderer({ blocks, ctx }: { blocks: CmsBlock[]; ctx: RenderContext }) {
  // A SCHEDULED OR TARGETED SECTION IS FILTERED HERE, on the server, before
  // anything renders — so a banner that starts on Friday is not in Thursday's
  // HTML at all, and a "sign up" block is not delivered to someone who has.
  // The admin preview keeps everything: the point of the preview is to see
  // what you are building, including the part that is not live yet.
  const live = blocks.filter((b) => b.visible && (ctx.admin || sectionIsLive(b, { signedIn: ctx.signedIn })))
    .sort((a, b) => a.sort_order - b.sort_order);
  // "First" is the first section a visitor READS — it owns the page's <h1> and
  // the hero image's priority. A pinned bar, a spacer or a divider sorted
  // above it is not where the page starts.
  const lead = live.findIndex((b) => !PINNED_SECTIONS.has(b.type) && b.type !== "spacer" && b.type !== "divider");
  return (
    <>
      {live.map((block, i) => (
        <CmsSection key={block.id ?? i} block={block} ctx={ctx} first={i === lead} />
      ))}
    </>
  );
}

/**
 * The context a page builds once and hands to the renderer. Kept as a factory
 * so every caller gets the same defaults and nobody has to remember that an
 * empty media index is a Map and not an object.
 */
export function renderContext(input: {
  locale: string;
  t: CmsT;
  media?: MediaIndex;
  data?: CmsLiveData;
  admin?: boolean;
  draftPreview?: boolean;
  showAuth?: boolean;
  signedIn?: boolean;
  slots?: SlotMap;
  start?: StartCta;
  site?: ContactSite;
  contact?: { topic: TicketTopic | null; email: string };
  faq?: FaqPages;
  faqChannels?: FaqChannels;
}): RenderContext {
  return {
    locale: input.locale,
    t: input.t,
    media: input.media ?? new Map(),
    data: input.data ?? EMPTY_LIVE_DATA,
    admin: input.admin,
    draftPreview: input.draftPreview,
    showAuth: input.showAuth,
    signedIn: input.signedIn,
    slots: input.slots,
    start: input.start,
    site: input.site,
    contact: input.contact,
    faq: input.faq,
    faqChannels: input.faqChannels,
  };
}

/* ────────────────────────────────────────────────────────────────────────
   THE SECTION FRAME
   ──────────────────────────────────────────────────────────────────────── */

/**
 * Every section is wrapped identically: one element carrying its own id (the
 * scope custom CSS is rewritten under), its style variables, its responsive
 * visibility and its analytics name.
 *
 * `spacer` and `divider` are the two types with no inner column — a spacer IS
 * its padding, and a rule that stops short of the gutters looks like a
 * mistake.
 */
function CmsSection({ block, ctx, first }: { block: CmsBlock; ctx: RenderContext; first: boolean }) {
  const id = block.id ?? `s${block.sort_order}`;
  const { className, style } = resolveStyle(block.style);
  const anchor = cleanAnchor(block.anchor);

  let body: React.ReactNode = null;
  try {
    body = renderBlock(block, ctx, first);
  } catch {
    // A section that throws must not take the page with it. In production it
    // simply is not there; in the preview it says so.
    if (!ctx.admin) return null;
    body = (
      <div className="cms-broken" data-cms-broken>
        <p className="font-semibold">{ctx.t("cms.sectionError")}</p>
        <p className="mt-1">{ctx.t("cms.sectionErrorBody")}</p>
      </div>
    );
  }
  if (body === null) return null;

  const bare = block.type === "spacer" || block.type === "divider";

  /**
   * A PROMO BAR AND A STICKY CTA ARE NOT IN THE FLOW. One sits at the top of
   * the page, one at the bottom of the viewport, and both are the section
   * types whose whole job is to stay visible while the visitor scrolls past
   * everything else. They keep the section frame — their own id, their own
   * analytics name, their own custom CSS scope — and trade the padding for a
   * fixed position and a safe-area inset, so a sticky CTA never lands under
   * a phone's home indicator.
   */
  const pinned = PINNED_SECTIONS.has(block.type);
  const pinnedClass = block.type === "promo_bar"
    ? "cms-pinned cms-pinned-top"
    : "cms-pinned cms-pinned-bottom";

  return (
    <section
      data-cms-section={id}
      data-cms-type={block.type}
      {...(block.analytics_id ? { "data-analytics": block.analytics_id } : {})}
      {...(anchor ? { id: anchor } : {})}
      className={pinned ? cn(pinnedClass, className) : className}
      style={style}
    >
      {bare ? body : <div className="cms-in">{body}</div>}
    </section>
  );
}

/** An anchor ends up in a URL and in a CSS selector; only the safe shape
 *  survives, and an unsafe one becomes no anchor rather than a broken one. */
function cleanAnchor(value: string | null | undefined): string | null {
  const a = (value ?? "").trim().replace(/^#/, "");
  return /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(a) ? a : null;
}

/* ────────────────────────────────────────────────────────────────────────
   THE SECTIONS
   ──────────────────────────────────────────────────────────────────────── */

function renderBlock(block: CmsBlock, ctx: RenderContext, first: boolean): React.ReactNode {
  const c: CmsBlockContent = block.content ?? {};
  const { locale, t } = ctx;
  const T = (k: keyof CmsBlockContent) => lt(c[k] as never, locale);
  const items = c.items ?? [];
  const img = (url: string | undefined) => metaFor(ctx.media, url);

  // The about page's nine sections live in their own file.
  if (isAboutType(block.type)) return renderAboutBlock(block, ctx, first);
  // Kontakt V2: the whole contact page, in its own file.
  if (isContactPageType(block.type)) return renderContactPage(block, ctx, first);
  // FAQ V1: the /faq page — hero, search, the questions, the closing tile.
  if (isFaqPageType(block.type)) return renderFaqPage(block, ctx, first);

  switch (block.type) {
    /* ── LAYOUT ─────────────────────────────────────────────────────────── */

    case "hero":
      return (
        <div className="grid items-center gap-10 lg:grid-cols-2">
          <div className="cms-center-x max-w-2xl">
            {T("badge") && (
              <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-accent/25 bg-accent-soft/60 px-3.5 py-1.5 font-display text-[11.5px] font-semibold uppercase tracking-[0.16em] text-accent">
                <Sparkles size={13} aria-hidden />{T("badge")}
              </p>
            )}
            <h1 className="font-display text-[clamp(2rem,5.5vw,3.75rem)] font-semibold leading-[1.05] tracking-tight">
              {T("title")}
            </h1>
            {T("subtitle") && (
              <p className="mt-5 max-w-xl text-[clamp(0.95rem,1.6vw,1.15rem)] leading-relaxed text-muted">
                {T("subtitle")}
              </p>
            )}
            <CtaRow content={c} locale={locale} className="mt-8" />
          </div>
          <Reveal>
            {c.mediaUrl && videoEmbedUrl(c.mediaUrl) ? (
              <LazyVideo embed={videoEmbedUrl(c.mediaUrl)} posterUrl={safeUrl(c.posterUrl)} label={t("cms.video")} />
            ) : c.mediaUrl ? (
              <div className="overflow-hidden rounded-3xl border border-line shadow-2xl">
                {/* The hero image is the LCP element on nearly every page:
                    eager, high priority, and never lazy. */}
                <CmsImage url={c.mediaUrl} alt={T("alt") || T("title")} meta={img(c.mediaUrl)}
                  priority={first} aspect="16 / 10" sizes="(max-width: 1023px) 100vw, 50vw"
                  className="h-full w-full object-cover" />
              </div>
            ) : (
              <HeroMockup />
            )}
          </Reveal>
        </div>
      );

    case "cta":
      return (
        <Reveal className="mx-auto max-w-2xl text-center">
          <h2 className="font-display text-[clamp(1.5rem,3.5vw,2.5rem)] font-semibold tracking-tight">{T("title")}</h2>
          {T("description") && <p className="mt-3 text-[15px] leading-relaxed text-muted">{T("description")}</p>}
          <CtaRow content={c} locale={locale} className="mt-7 justify-center" />
        </Reveal>
      );

    case "page_hero": {
      // The header of a subpage. It owns the page's <h1> when it opens the
      // page; anywhere further down it is a section heading like any other.
      const Title = first ? "h1" : "h2";
      const after = safeUrl(c.mediaUrl);
      const before = after ? safeUrl(c.media2Url) : null;
      return (
        <div className="relative isolate" data-page-hero={after ? (before ? "pair" : "image") : "text"}>
          {/* The glow. Clipped SIDEWAYS to the section's own column, so it can
              never widen the page into a sideways scroll on a phone; free
              vertically, so it fades out instead of ending on a hard edge. */}
          <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-20 bottom-0 -z-10 overflow-x-clip">
            <div className="absolute left-1/2 top-0 h-[26rem] w-full max-w-[52rem] -translate-x-1/2 bg-[radial-gradient(closest-side,rgb(var(--accent)/0.20),transparent)]" />
            <div className="absolute right-0 top-24 h-[18rem] w-[60%] max-w-[30rem] bg-[radial-gradient(closest-side,rgb(var(--violet)/0.12),transparent)]" />
          </div>
          <div className={after
            ? "grid items-center gap-12 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-16"
            : "mx-auto max-w-3xl text-center"}>
            <div className={after ? "max-w-2xl" : ""}>
              {T("badge") && (
                <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent-soft/60 px-3.5 py-1.5 font-display text-[11.5px] font-semibold uppercase tracking-[0.16em] text-accent shadow-[0_10px_30px_-18px_rgb(var(--accent)/0.9)]">
                  <Sparkles size={13} aria-hidden />{T("badge")}
                </p>
              )}
              <Title className="text-balance font-display text-[clamp(2.1rem,5.4vw,3.75rem)] font-semibold leading-[1.04] tracking-[-0.03em]">
                {T("title")}
              </Title>
              {T("subtitle") && (
                <p className={`mt-5 text-pretty text-[clamp(1rem,1.6vw,1.18rem)] leading-relaxed text-muted ${after ? "max-w-xl" : "mx-auto max-w-2xl"}`}>
                  {T("subtitle")}
                </p>
              )}
              <CtaRow content={c} locale={locale} className={after ? "mt-8" : "mt-8 justify-center"} />
            </div>
            {after && (
              <PageHeroVisual after={after} before={before} alt={T("alt") || T("title")}
                labels={{ before: t("landing.before"), after: t("landing.after") }}
                media={ctx.media} priority={first} />
            )}
          </div>
        </div>
      );
    }

    case "spacer":
      // The padding IS the section; there is nothing to draw.
      return <div aria-hidden style={{ height: 0 }} />;

    case "divider":
      return (
        <div className="cms-in">
          <hr className="border-0 border-t border-line" />
        </div>
      );

    /* ── TEXT ───────────────────────────────────────────────────────────── */

    case "text":
      return (
        <Reveal className="cms-center-x max-w-3xl">
          {T("title") && <SectionHeading>{T("title")}</SectionHeading>}
          {paragraphs(T("description")).map((p, i) => (
            <p key={i} className={`text-[15px] leading-relaxed text-muted sm:text-base ${i === 0 ? "mt-4" : "mt-3"}`}>{p}</p>
          ))}
        </Reveal>
      );

    case "rich_text":
    case "legal": {
      // A legal DOCUMENT (content.doc, lib/legal/content.ts) is stored text,
      // shown line for line by LegalText — React escapes it, no markup is
      // printed. This is what the builder preview (/podglad) shows.
      const legal = block.type === "legal" ? readLegalDoc(c) : null;
      if (legal) return <LegalDocSection doc={legal} locale={locale} t={t} preview={ctx.draftPreview === true} />;
      // Authored markup when there is any, the plain paragraphs the old
      // `legal` sections already hold when there is not. Both are sanitised.
      const html = sanitizeRichText(lt(c.html, locale));
      return (
        <div className="cms-center-x max-w-3xl">
          {T("title") && <SectionHeading>{T("title")}</SectionHeading>}
          {html ? (
            <div className="cms-rt mt-4" dangerouslySetInnerHTML={{ __html: anchorHeadings(html) }} />
          ) : (
            <div className="cms-rt mt-4">
              {paragraphs(T("description")).map((p, i) => <p key={i}>{p}</p>)}
            </div>
          )}
        </div>
      );
    }

    case "faq":
      return (
        <>
          <Reveal><SectionHeading>{T("title")}</SectionHeading></Reveal>
          <div className="mx-auto mt-8 max-w-3xl space-y-3">
            {items.map((it, i) => (
              <details key={i} className="group rounded-2xl border border-line bg-surface px-5 py-4 text-left transition-colors open:border-accent/30">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-semibold">
                  {lt(it.title, locale)}
                  <span aria-hidden className="shrink-0 text-accent transition-transform group-open:rotate-45">+</span>
                </summary>
                {it.description && (
                  <p className="mt-3 text-sm leading-relaxed text-muted">{lt(it.description, locale)}</p>
                )}
              </details>
            ))}
          </div>
        </>
      );

    case "stats":
      return (
        <div className="cms-grid" style={{ "--cms-cols": String(items.length || 4) } as React.CSSProperties}>
          {items.map((it, i) => (
            <Reveal key={i} delay={i * 70}>
              <div className="rounded-2xl border border-line bg-surface p-6 text-center">
                <p className="font-display text-[clamp(1.75rem,4vw,2.75rem)] font-semibold leading-none text-accent">{it.value}</p>
                <p className="mt-2 text-[13px] text-muted">{lt(it.title, locale)}</p>
              </div>
            </Reveal>
          ))}
        </div>
      );

    /* ── MEDIA ──────────────────────────────────────────────────────────── */

    case "media": {
      const video = c.mediaUrl ? videoEmbedUrl(c.mediaUrl) : null;
      if (!video && !safeUrl(c.mediaUrl)) return null;
      return (
        <Reveal>
          <figure className="mx-auto max-w-5xl">
            {video ? (
              <LazyVideo embed={video} posterUrl={safeUrl(c.posterUrl)} label={t("cms.video")} />
            ) : (
              <div className="overflow-hidden rounded-3xl border border-line">
                <CmsImage url={c.mediaUrl} alt={T("alt")} meta={img(c.mediaUrl)}
                  aspect="16 / 9" sizes="(max-width: 1023px) 100vw, 1024px"
                  className="h-full w-full object-cover" />
              </div>
            )}
            {(T("title") || T("description")) && (
              <figcaption className="mt-4 text-center">
                {T("title") && <p className="font-display text-base font-semibold">{T("title")}</p>}
                {T("description") && <p className="mt-1.5 text-sm text-muted">{T("description")}</p>}
              </figcaption>
            )}
          </figure>
        </Reveal>
      );
    }

    case "video":
      return (
        <>
          {T("title") && <Reveal><SectionHeading>{T("title")}</SectionHeading></Reveal>}
          {T("subtitle") && <p className="mt-2 max-w-2xl text-sm text-muted">{T("subtitle")}</p>}
          <Reveal className="mt-8">
            <LazyVideo embed={c.mediaUrl ? videoEmbedUrl(c.mediaUrl) : null}
              posterUrl={safeUrl(c.posterUrl)} label={t("cms.video")} />
          </Reveal>
          {items.length > 0 && (
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              {items.slice(0, 3).map((it, i) => (
                <LazyVideo key={i} embed={it.url ? videoEmbedUrl(it.url) : null}
                  posterUrl={safeUrl(it.mediaUrl)} label={t("cms.video")} />
              ))}
            </div>
          )}
        </>
      );

    case "gallery":
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <div className="cms-grid mt-8">
            {items.map((it, i) => (
              <Reveal key={i} delay={(i % 4) * 60}>
                <figure className="group overflow-hidden rounded-2xl border border-line bg-raised">
                  <CmsImage url={it.mediaUrl} alt={lt(it.alt, locale) || lt(it.title, locale)}
                    meta={img(it.mediaUrl)} aspect="4 / 5" sizes="(max-width: 639px) 100vw, 25vw"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
                  {lt(it.title, locale) && (
                    <figcaption className="px-3 py-2.5 text-[12.5px] font-medium">{lt(it.title, locale)}</figcaption>
                  )}
                </figure>
              </Reveal>
            ))}
          </div>
        </>
      );

    case "showcase":
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <div className="cms-grid mt-8" style={{ "--cms-cols": "6" } as React.CSSProperties}>
            {items.map((it, i) => (
              <Reveal key={i} delay={i * 50}>
                <div className="group relative aspect-[4/5] overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-accent/15 via-raised to-accent2/10">
                  {it.mediaUrl ? (
                    <CmsImage url={it.mediaUrl} alt={lt(it.alt, locale) || lt(it.title, locale)}
                      meta={img(it.mediaUrl)} aspect="4 / 5" sizes="(max-width: 639px) 50vw, 17vw"
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />
                  ) : (
                    <div aria-hidden className="absolute inset-x-6 bottom-8 top-10 rounded-xl bg-gradient-to-b from-line/40 to-transparent" />
                  )}
                  {lt(it.title, locale) && (
                    <span className="absolute bottom-2.5 left-3 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-semibold text-white">
                      {lt(it.title, locale)}
                    </span>
                  )}
                </div>
              </Reveal>
            ))}
          </div>
        </>
      );

    case "before_after":
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <Reveal className="mt-8">
            <BeforeAfter beforeUrl={safeUrl(c.mediaUrl)} afterUrl={safeUrl(c.media2Url)}
              beforeLabel={t("landing.before")} afterLabel={t("landing.after")} />
          </Reveal>
        </>
      );

    case "logo_cloud":
      return (
        <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-6 opacity-70">
          {items.map((it, i) => (
            <div key={i} className="flex h-8 items-center">
              {it.mediaUrl ? (
                <CmsImage url={it.mediaUrl} alt={lt(it.title, locale)} meta={img(it.mediaUrl)}
                  className="max-h-8 w-auto object-contain" />
              ) : (
                <span className="text-sm font-semibold text-faint">{lt(it.title, locale)}</span>
              )}
            </div>
          ))}
        </div>
      );

    /* ── GRIDS ──────────────────────────────────────────────────────────── */

    case "features":
    case "benefits":
    case "cards":
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <div className="cms-grid mt-8">
            {items.map((it, i) => (
              <Reveal key={i} delay={(i % 3) * 70}>
                <Card item={it} locale={locale} media={ctx.media} plain={block.type === "features"} />
              </Reveal>
            ))}
          </div>
        </>
      );

    case "workflow":
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <ol className="cms-grid mt-8">
            {items.map((it, i) => (
              <Reveal key={i} delay={i * 90}>
                <li className="h-full list-none rounded-2xl border border-line bg-surface p-6">
                  <span aria-hidden className="font-display text-3xl font-bold text-accent/40">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <p className="mt-2 font-display text-base font-semibold">{lt(it.title, locale)}</p>
                  {it.description && <p className="mt-1.5 text-sm leading-relaxed text-muted">{lt(it.description, locale)}</p>}
                </li>
              </Reveal>
            ))}
          </ol>
        </>
      );

    case "use_cases":
      return (
        <>
          {T("title") && <Reveal><SectionHeading>{T("title")}</SectionHeading></Reveal>}
          <div className="mt-5 flex flex-wrap gap-2.5">
            {items.map((it, i) => (
              <span key={i} className="rounded-full border border-line bg-surface px-4 py-2 text-sm font-medium text-muted transition-colors hover:border-accent/40 hover:text-ink">
                {lt(it.title, locale)}
              </span>
            ))}
          </div>
        </>
      );

    case "testimonials":
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <div className="cms-grid mt-8">
            {items.map((it, i) => (
              <Reveal key={i} delay={(i % 3) * 70}>
                <figure className="flex h-full flex-col rounded-2xl border border-line bg-surface p-6">
                  <Quote aria-hidden size={20} className="text-accent/50" />
                  <blockquote className="mt-3 flex-1 text-[15px] leading-relaxed text-muted">
                    {lt(it.description, locale)}
                  </blockquote>
                  <figcaption className="mt-5 flex items-center gap-3">
                    {it.mediaUrl && (
                      <CmsImage url={it.mediaUrl} alt="" meta={img(it.mediaUrl)}
                        className="h-9 w-9 rounded-full object-cover" />
                    )}
                    <span>
                      <span className="block text-[13.5px] font-semibold">{lt(it.title, locale)}</span>
                      {it.value && <span className="block text-[12px] text-faint">{it.value}</span>}
                    </span>
                  </figcaption>
                </figure>
              </Reveal>
            ))}
          </div>
        </>
      );

    case "comparison":
      // title = what is being compared, description = us, value = them.
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <Reveal className="mt-8 overflow-x-auto">
            <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="py-3 pr-4 font-medium text-muted">{t("cms.compareFeature")}</th>
                  <th scope="col" className="py-3 pr-4 font-semibold text-accent">{lt(c.ctaLabel, locale) || "GrovBase"}</th>
                  <th scope="col" className="py-3 font-medium text-muted">{lt(c.cta2Label, locale) || t("cms.compareOther")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={i} className="border-b border-line/70">
                    <th scope="row" className="py-3 pr-4 font-normal">{lt(it.title, locale)}</th>
                    <td className="py-3 pr-4 font-medium">
                      <Mark on={lt(it.description, locale)} />
                    </td>
                    <td className="py-3 text-muted"><Mark on={it.value ?? ""} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Reveal>
        </>
      );

    case "product_lock":
      return (
        <Reveal>
          <div className="rounded-3xl border border-line bg-surface p-8 sm:p-10">
            {T("badge") && (
              <p className="mb-5 inline-block font-display text-xs uppercase tracking-[0.2em] text-accent">{T("badge")}</p>
            )}
            <SectionHeading>{T("title")}</SectionHeading>
            {T("description") && <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{T("description")}</p>}
            <div className="mt-6 flex flex-wrap gap-2.5">
              {items.map((it, i) => (
                <span key={i} className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-4 py-2 text-sm font-medium text-accent">
                  <Check size={14} aria-hidden />{lt(it.title, locale)}
                </span>
              ))}
            </div>
          </div>
        </Reveal>
      );

    case "text_image": {
      const right = c.alignment !== "left";
      const text = (
        <>
          <SectionHeading>{T("title")}</SectionHeading>
          {paragraphs(T("description")).map((p, i) => (
            <p key={i} className="mt-3 text-[15px] leading-relaxed text-muted sm:text-base">{p}</p>
          ))}
          <CtaRow content={c} locale={locale} className="mt-6" />
        </>
      );
      // NO PICTURE YET IS A TEXT SECTION, not a text and an empty frame — the
      // "O nas" photo of the people behind GrovBase is added later, and until
      // then the words stand on their own. The builder's preview keeps the
      // place visible, so the admin knows where the picture will go.
      if (!safeUrl(c.mediaUrl)) {
        if (!ctx.admin) return <Reveal className="cms-center-x max-w-3xl">{text}</Reveal>;
        return (
          <div className="grid items-center gap-10 lg:grid-cols-2">
            <Reveal className={right ? "" : "lg:order-2"}>{text}</Reveal>
            <div className={`flex aspect-[16/10] items-center justify-center rounded-3xl border border-dashed border-line px-6 text-center text-[13px] text-faint ${right ? "lg:order-2" : ""}`}>
              {t("cms.photoPlaceholder")}
            </div>
          </div>
        );
      }
      return (
        <div className="grid items-center gap-10 lg:grid-cols-2">
          <Reveal className={right ? "" : "lg:order-2"}>{text}</Reveal>
          <Reveal className={right ? "lg:order-2" : ""}>
            <div className="overflow-hidden rounded-3xl border border-line">
              <CmsImage url={c.mediaUrl} alt={T("alt") || T("title")} meta={img(c.mediaUrl)}
                aspect="16 / 10" sizes="(max-width: 1023px) 100vw, 50vw"
                className="h-full w-full object-cover" />
            </div>
          </Reveal>
        </div>
      );
    }

    /* ── LIVE PRODUCT DATA ──────────────────────────────────────────────── */

    case "tools_grid": {
      const wanted = new Set(c.filter ?? []);
      const tools = ctx.data.tools.filter((tool) => wanted.size === 0 || wanted.has(tool.group));
      if (tools.length === 0) return null;
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <div className="cms-grid mt-8">
            {tools.map((tool) => (
              <Link key={tool.key} href={tool.href}
                className="group flex h-full flex-col rounded-2xl border border-line bg-surface p-5 transition-colors hover:border-accent/35">
                <span className="flex items-center gap-2">
                  <span className="text-[14.5px] font-semibold">{t(tool.nameKey)}</span>
                  {tool.status !== "ACTIVE" && (
                    <span className="rounded-full bg-raised px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-faint">
                      {t(tool.status === "COMING_SOON" ? "cms.soon" : "cms.maintenance")}
                    </span>
                  )}
                </span>
                <span className="mt-auto pt-4 text-[12.5px] font-medium text-accent opacity-0 transition-opacity group-hover:opacity-100">
                  {t("cms.open")} →
                </span>
              </Link>
            ))}
          </div>
        </>
      );
    }

    case "models": {
      const models = ctx.data.models;
      if (models.length === 0) return null;
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <div className="cms-grid mt-8">
            {models.map((m) => (
              <div key={m.id} className="flex h-full flex-col rounded-2xl border border-line bg-surface p-5">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-[14.5px] font-semibold">{m.name}</span>
                  {m.badge && (
                    <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-accent">
                      {m.badge}
                    </span>
                  )}
                </span>
                {m.description && <p className="mt-2 text-[13px] leading-relaxed text-muted">{m.description}</p>}
              </div>
            ))}
          </div>
        </>
      );
    }

    case "pricing_table":
    case "pricing": {
      const plans = ctx.data.plans;
      if (plans.length === 0) return null;
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <div className="cms-grid mt-8" style={{ "--cms-cols": String(Math.min(plans.length, 4)) } as React.CSSProperties}>
            {plans.map((p) => (
              <div key={p.slug}
                className={`relative flex h-full flex-col rounded-2xl border bg-surface p-6 text-left ${p.featured ? "border-accent2 shadow-lg" : "border-line"}`}>
                {p.featured && (
                  <span className="brand-gradient absolute -top-2.5 left-5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold text-white">
                    ★ {t("plan.recommended")}
                  </span>
                )}
                <p className="text-sm font-semibold">{p.name}</p>
                <p className="mt-2 font-display text-[1.9rem] font-semibold leading-none tracking-tight">
                  {p.priceCents === 0 ? "0 zł" : formatPrice(p.priceCents, p.currency)}
                </p>
                <p className="mt-1.5 text-xs text-muted">
                  {/* 0195: Free is an account status, not a monthly pool — its card names the one-off survey bonus. */}
                  {p.priceCents === 0 ? t("plan.freeCredits") : t("plan.creditsMo", { n: formatCredits(p.monthlyCredits) })}
                </p>
                {p.description && <p className="mt-3 text-[13px] leading-relaxed text-muted">{p.description}</p>}
                {p.features.length > 0 && (
                  <ul className="mt-4 space-y-1.5 text-[13px] text-muted">
                    {p.features.map((f, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <Check size={14} aria-hidden className="mt-0.5 shrink-0 text-accent" />{f}
                      </li>
                    ))}
                  </ul>
                )}
                {c.ctaUrl && lt(c.ctaLabel, locale) && (
                  <Link href={c.ctaUrl}
                    className={`mt-6 rounded-xl px-4 py-2.5 text-center text-sm font-semibold transition-opacity ${p.featured ? "brand-gradient text-white hover:opacity-90" : "border border-line hover:bg-raised"}`}>
                    {lt(c.ctaLabel, locale)}
                  </Link>
                )}
              </div>
            ))}
          </div>
        </>
      );
    }

    /* ── FORMS AND CONTACT ──────────────────────────────────────────────── */

    case "contact":
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <Reveal className="mt-8">
            <dl className="mx-auto max-w-2xl divide-y divide-line rounded-2xl border border-line bg-surface">
              {items.map((it, i) => {
                const href = safeUrl(it.url) ?? mailOrTel(it.url);
                const value = lt(it.description, locale);
                return (
                  <div key={i} className="flex min-h-[44px] flex-col justify-center gap-0.5 px-5 py-3.5 text-left sm:flex-row sm:items-center sm:gap-6">
                    <dt className="text-sm text-muted sm:w-40 sm:shrink-0">{lt(it.title, locale)}</dt>
                    <dd className="min-w-0 break-words text-sm font-medium">
                      {href ? (
                        <a href={href} rel="noreferrer" className="text-accent underline-offset-4 transition-colors hover:underline">
                          {value || href}
                        </a>
                      ) : value}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </Reveal>
        </>
      );

    case "contact_hub": {
      const tiles = (c.tiles ?? []).filter((it) => lt(it.title, locale));
      const aside = T("badge");
      const asideId = `cms-${block.id ?? block.sort_order}-quick`;
      return (
        <div className={tiles.length > 0
          ? "grid items-start gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:gap-8"
          : "mx-auto max-w-2xl"}>
          <div data-contact-form-card
            className="relative overflow-hidden rounded-[1.75rem] border border-line bg-surface p-5 text-left shadow-[0_30px_80px_-52px_rgb(var(--accent)/0.6)] sm:p-8">
            <span aria-hidden className="pointer-events-none absolute inset-x-8 top-0 h-px bg-[linear-gradient(90deg,transparent,rgb(var(--accent)/0.75),transparent)]" />
            <span aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-60 w-60 bg-[radial-gradient(closest-side,rgb(var(--accent)/0.14),transparent)]" />
            <div className="relative">
              {T("title") && <h2 className="font-display text-[1.4rem] font-semibold tracking-tight sm:text-[1.65rem]">{T("title")}</h2>}
              {T("description") && <p className="mt-2 max-w-xl text-[14.5px] leading-relaxed text-muted">{T("description")}</p>}
              <div className={T("title") || T("description") ? "mt-6" : ""}>
                <CmsForm
                  kind="contact"
                  layout="card"
                  handler={c.formHandler}
                  submitLabel={lt(c.ctaLabel, locale) || t("cms.formSend")}
                  consent={lt(c.subtitle, locale)}
                  privacy={{ label: t("launch.privacyPage"), href: "/polityka-prywatnosci" }}
                  labels={{
                    name: t("cms.formName"), email: t("cms.formEmail"), topic: t("cms.formTopic"),
                    message: t("cms.formMessage"), sending: t("cms.formSending"),
                    ok: t("cms.formOk"), error: t("cms.formError"), required: t("cms.formRequired"),
                  }}
                  topics={items.map((it) => ({ value: it.value ?? "", label: lt(it.title, locale) }))
                    .filter((o) => o.value && o.label)}
                />
              </div>
            </div>
          </div>
          {tiles.length > 0 && (
            <aside {...(aside ? { "aria-labelledby": asideId } : { "aria-label": t("cms.quickContact") })} className="text-left">
              {aside && (
                <h2 id={asideId} className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.14em] text-faint">{aside}</h2>
              )}
              <ul className={`grid gap-3 sm:grid-cols-2 lg:grid-cols-1 ${aside ? "mt-4" : ""}`}>
                {tiles.map((it, i) => (
                  <li key={i}><ContactTile item={it} locale={locale} /></li>
                ))}
              </ul>
            </aside>
          )}
        </div>
      );
    }

    case "contact_form":
    case "newsletter":
      return (
        <>
          <Heading title={T("title")} body={T("description")} />
          <div className="mx-auto mt-8 max-w-xl text-left">
            <CmsForm
              kind={block.type === "newsletter" ? "newsletter" : "contact"}
              handler={c.formHandler}
              submitLabel={lt(c.ctaLabel, locale) || t(block.type === "newsletter" ? "cms.formSubscribe" : "cms.formSend")}
              consent={lt(c.subtitle, locale)}
              labels={{
                name: t("cms.formName"), email: t("cms.formEmail"), topic: t("cms.formTopic"),
                message: t("cms.formMessage"), sending: t("common.loading"),
                ok: t("cms.formOk"), error: t("cms.formError"), required: t("cms.formRequired"),
              }}
              topics={items.map((it) => ({ value: it.value ?? "", label: lt(it.title, locale) }))
                .filter((o) => o.value && o.label)}
            />
          </div>
        </>
      );

    /* ── CONVERSION ─────────────────────────────────────────────────────
     *
     * These sell, and they are held to one rule: every number on screen is
     * a value an admin typed. No invented scarcity, no counter that watches
     * the visitor, no timer that starts again when it runs out. When a
     * deadline passes the section says the offer closed, or it leaves.
     */

    case "countdown": {
      const ended = T("endedLabel");
      if (!c.deadline) return null;
      // A deadline already behind us, with nothing to say about it, is a
      // section that should not be on the page at all.
      if (!ended && Date.parse(c.deadline) <= Date.now()) return null;
      return (
        <Reveal className="cms-center-x max-w-3xl text-center">
          {T("title") && <SectionHeading>{T("title")}</SectionHeading>}
          {T("subtitle") && <p className="mt-3 text-[15px] leading-relaxed text-muted">{T("subtitle")}</p>}
          <Countdown
            deadline={c.deadline}
            className="mt-7"
            labels={[t("cms.time.days"), t("cms.time.hours"), t("cms.time.minutes"), t("cms.time.seconds")]}
            onEnded={ended ? <p className="mt-6 text-[15px] font-semibold text-muted">{ended}</p> : null}
          />
          <CtaRow content={c} locale={locale} className="mt-8 justify-center" />
        </Reveal>
      );
    }

    case "promo_bar":
      return (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-center">
          {T("badge") && (
            <span className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.12em]">
              {T("badge")}
            </span>
          )}
          {T("title") && <span className="text-[13.5px] font-semibold sm:text-[14.5px]">{T("title")}</span>}
          {c.deadline && (
            <Countdown
              deadline={c.deadline} compact
              labels={[t("cms.time.days"), t("cms.time.hours"), t("cms.time.minutes"), t("cms.time.seconds")]}
              className="text-[13.5px]"
            />
          )}
          <CtaRow content={c} locale={locale} className="justify-center" />
        </div>
      );

    case "offer": {
      const includes = items.filter((it) => lt(it.title, locale));
      return (
        <Reveal className="mx-auto max-w-2xl">
          <div className="panel rounded-3xl p-6 text-center sm:p-9">
            {T("badge") && (
              <p className="mb-4 inline-flex rounded-full border border-accent/25 bg-accent-soft/60 px-3.5 py-1.5 font-display text-[11.5px] font-semibold uppercase tracking-[0.16em] text-accent">
                {T("badge")}
              </p>
            )}
            {T("title") && <SectionHeading>{T("title")}</SectionHeading>}
            {T("description") && (
              <p className="mt-3 text-[15px] leading-relaxed text-muted">{T("description")}</p>
            )}
            {T("price") && (
              <p className="mt-6 flex flex-wrap items-baseline justify-center gap-3">
                {T("oldPrice") && (
                  <span className="text-[18px] font-medium text-faint line-through">{T("oldPrice")}</span>
                )}
                <span className="font-display text-[clamp(2rem,6vw,3rem)] font-semibold leading-none tracking-tight">
                  {T("price")}
                </span>
              </p>
            )}
            {T("priceNote") && <p className="mt-2 text-[12.5px] text-faint">{T("priceNote")}</p>}
            {includes.length > 0 && (
              <ul className="mx-auto mt-7 max-w-md space-y-2.5 text-left">
                {includes.map((it, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-[14px] leading-relaxed">
                    <Check size={16} aria-hidden className="mt-0.5 shrink-0 text-accent" />
                    <span>{lt(it.title, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
            <CtaRow content={c} locale={locale} className="mt-8 justify-center" />
          </div>
        </Reveal>
      );
    }

    case "bonus":
      return (
        <div className="grid items-center gap-8 lg:grid-cols-[1.1fr_1fr]">
          <Reveal>
            {T("badge") && (
              <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-accent/25 bg-accent-soft/60 px-3.5 py-1.5 font-display text-[11.5px] font-semibold uppercase tracking-[0.16em] text-accent">
                <Gift size={13} aria-hidden />{T("badge")}
              </p>
            )}
            {T("title") && <SectionHeading>{T("title")}</SectionHeading>}
            {T("description") && (
              <p className="mt-3 text-[15px] leading-relaxed text-muted">{T("description")}</p>
            )}
            {items.length > 0 && (
              <ul className="mt-6 space-y-3">
                {items.map((it, i) => (
                  <li key={i} className="flex items-start gap-3">
                    <span aria-hidden className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                      <ItemIcon name={it.icon} fallback={Check} size={15} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[14.5px] font-semibold">{lt(it.title, locale)}</span>
                      {lt(it.description, locale) && (
                        <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">
                          {lt(it.description, locale)}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <CtaRow content={c} locale={locale} className="mt-8" />
          </Reveal>
          {c.mediaUrl && (
            <Reveal className="overflow-hidden rounded-3xl border border-line shadow-xl">
              <CmsImage url={c.mediaUrl} alt={T("alt") || T("title")} meta={img(c.mediaUrl)}
                aspect="4 / 3" sizes="(max-width: 1023px) 100vw, 45vw"
                className="h-full w-full object-cover" />
            </Reveal>
          )}
        </div>
      );

    case "guarantee":
      return (
        <Reveal className="mx-auto max-w-3xl">
          <div className="panel flex flex-col items-center gap-5 rounded-3xl p-6 text-center sm:flex-row sm:items-start sm:gap-6 sm:p-8 sm:text-left">
            <span aria-hidden className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent">
              <ShieldCheck size={26} />
            </span>
            <div className="min-w-0">
              {T("title") && (
                <h2 className="font-display text-[clamp(1.2rem,2.6vw,1.6rem)] font-semibold tracking-tight">
                  {T("title")}
                </h2>
              )}
              {T("description") && (
                <p className="mt-2 text-[14.5px] leading-relaxed text-muted">{T("description")}</p>
              )}
              {items.length > 0 && (
                <ul className="mt-4 grid gap-2 sm:grid-cols-2">
                  {items.map((it, i) => (
                    <li key={i} className="flex items-start gap-2 text-[13.5px] leading-relaxed">
                      <Check size={15} aria-hidden className="mt-0.5 shrink-0 text-accent" />
                      <span>{lt(it.title, locale)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Reveal>
      );

    case "trust_badges":
      if (items.length === 0) return null;
      return (
        <ul className="flex flex-wrap items-center justify-center gap-x-6 gap-y-4 sm:gap-x-10">
          {items.map((it, i) => (
            <li key={i} className="flex items-center gap-2.5 text-[13px] font-semibold text-muted">
              <span aria-hidden className="flex h-9 w-9 items-center justify-center rounded-xl bg-raised text-accent">
                <ItemIcon name={it.icon} fallback={ShieldCheck} size={17} />
              </span>
              <span className="min-w-0">
                <span className="block">{lt(it.title, locale)}</span>
                {lt(it.description, locale) && (
                  <span className="block text-[11.5px] font-medium text-faint">{lt(it.description, locale)}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      );

    case "urgency_cta": {
      const ended = T("endedLabel");
      const over = c.deadline ? Date.parse(c.deadline) <= Date.now() : false;
      if (over && !ended) return null;
      return (
        <Reveal className="mx-auto max-w-3xl">
          <div className="panel rounded-3xl p-6 text-center sm:p-9">
            {T("title") && <SectionHeading>{T("title")}</SectionHeading>}
            {T("description") && (
              <p className="mt-3 text-[15px] leading-relaxed text-muted">{T("description")}</p>
            )}
            {c.deadline && (
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2 text-[13.5px] font-semibold text-accent">
                <Clock size={15} aria-hidden />
                <Countdown
                  deadline={c.deadline} compact
                  labels={[t("cms.time.days"), t("cms.time.hours"), t("cms.time.minutes"), t("cms.time.seconds")]}
                  onEnded={ended ? <span className="text-muted">{ended}</span> : null}
                />
              </div>
            )}
            <CtaRow content={c} locale={locale} className="mt-7 justify-center" />
          </div>
        </Reveal>
      );
    }

    case "sticky_cta":
      return (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
          {T("title") && <span className="text-[13.5px] font-semibold">{T("title")}</span>}
          <CtaRow content={c} locale={locale} className="justify-center" />
        </div>
      );

    /* ── CODE ───────────────────────────────────────────────────────────── */

    case "custom_code":
      return (
        <CustomBlock
          code={block.code}
          sectionId={block.id ?? `s${block.sort_order}`}
          admin={ctx.admin}
          label={{
            title: t("cms.sectionError"),
            body: t("cms.sectionErrorBody"),
            frame: T("title") || t("cms.sectionType.custom_code"),
          }}
        />
      );

    default:
      return null;
  }
}

/* ────────────────────────────────────────────────────────────────────────
   SHARED PIECES
   ──────────────────────────────────────────────────────────────────────── */

/** The icon an admin chose for a list item, or the section's own default.
 *  `cmsIcon` returns a COMPONENT, not an element — rendering the result
 *  directly is the mistake this exists to prevent. */
function ItemIcon({ name, fallback: Fallback, size }: {
  name?: string; fallback: LucideIcon; size: number;
}) {
  const Icon = cmsIcon(name) ?? Fallback;
  return <Icon size={size} />;
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="font-display text-[clamp(1.4rem,3.2vw,2.25rem)] font-semibold leading-tight tracking-tight">
      {children}
    </h2>
  );
}

function Heading({ title, body }: { title: string; body: string }) {
  if (!title && !body) return null;
  return (
    <Reveal className="cms-center-x max-w-2xl">
      {title && <SectionHeading>{title}</SectionHeading>}
      {body && <p className="mt-3 text-[15px] leading-relaxed text-muted">{body}</p>}
    </Reveal>
  );
}

/** The one/two-button row every call to action uses, so a CTA looks the same
 *  in a hero, a text+image and a closing section. */
function CtaRow({ content, locale, className }: {
  content: CmsBlockContent; locale: string; className?: string;
}) {
  const label = lt(content.ctaLabel, locale);
  const label2 = lt(content.cta2Label, locale);
  const href = internalOrHttps(content.ctaUrl);
  const href2 = internalOrHttps(content.cta2Url);
  if (!(label && href) && !(label2 && href2)) return null;
  return (
    <div className={`flex flex-wrap gap-3 ${className ?? ""}`}>
      {label && href && (
        <Link href={href} className="brand-gradient rounded-xl px-6 py-3 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90">
          {label}
        </Link>
      )}
      {label2 && href2 && (
        <Link href={href2} className="rounded-xl border border-line bg-surface px-6 py-3 text-sm font-semibold transition-colors hover:bg-raised">
          {label2}
        </Link>
      )}
    </div>
  );
}

function Card({ item, locale, media, plain }: {
  item: CmsItem; locale: string; media: MediaIndex; plain: boolean;
}) {
  const Icon = cmsIcon(item.icon);
  const href = internalOrHttps(item.url);
  const inner = (
    <>
      {item.mediaUrl && (
        <div className="mb-4 overflow-hidden rounded-xl">
          <CmsImage url={item.mediaUrl} alt={lt(item.alt, locale) || lt(item.title, locale)}
            meta={metaFor(media, item.mediaUrl)} aspect="16 / 10" sizes="(max-width: 639px) 100vw, 33vw"
            className="h-full w-full object-cover" />
        </div>
      )}
      {!item.mediaUrl && !plain && (
        <span aria-hidden className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
          {Icon ? <Icon size={19} /> : <Check size={19} />}
        </span>
      )}
      <span className={`flex flex-wrap items-center gap-2 ${item.mediaUrl ? "" : "mt-4"}`}>
        <h3 className="font-display text-[14.5px] font-semibold">{lt(item.title, locale)}</h3>
        {lt(item.badge, locale) && (
          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-accent">
            {lt(item.badge, locale)}
          </span>
        )}
      </span>
      {item.description && (
        <p className="mt-1.5 text-sm leading-relaxed text-muted">{lt(item.description, locale)}</p>
      )}
    </>
  );
  const className = "flex h-full flex-col rounded-2xl border border-line bg-surface p-5 text-left transition-[border-color,box-shadow,transform] duration-200 hover:border-accent/30 hover:shadow-[0_24px_50px_-34px_rgb(var(--accent)/0.6)] motion-safe:hover:-translate-y-0.5";
  return href ? <Link href={href} className={className}>{inner}</Link> : <div className={className}>{inner}</div>;
}

/** A comparison cell: a tick, a dash, or the words the admin typed. */
function Mark({ on }: { on: string }) {
  const value = on.trim().toLowerCase();
  if (value === "tak" || value === "yes" || value === "ja" || value === "+") {
    return <Check size={16} aria-hidden className="text-accent" />;
  }
  if (value === "nie" || value === "no" || value === "nein" || value === "-" || value === "") {
    return <Minus size={16} aria-hidden className="text-faint" />;
  }
  return <>{on}</>;
}

/** A blank line is the only formatting a plain textarea offers, so it is what
 *  decides where one paragraph ends — otherwise long copy is one grey blob. */
function paragraphs(text: string): string[] {
  return text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}

/** A CTA may point inside the app (/register, #cennik) or at an https URL.
 *  Anything else — including http and javascript: — is not a link. */
function internalOrHttps(url: string | undefined): string | null {
  const value = (url ?? "").trim();
  if (!value) return null;
  if (value.startsWith("/") || value.startsWith("#")) return value;
  return safeUrl(value);
}

/** Contact rows are allowed the two schemes a contact row is for. */
function mailOrTel(url: string | undefined): string | null {
  const value = (url ?? "").trim();
  return /^(mailto:[^\s]+@[^\s]+|tel:\+?[0-9\s-]+)$/i.test(value) ? value : null;
}

/**
 * Give every heading in a legal document an id, so the table of contents can
 * link to it. The ids come from a counter rather than from the heading text:
 * a slug built from Polish headings collides more often than it looks, and a
 * ToC that jumps to the wrong clause is worse than one that shows nothing.
 */
export function anchorHeadings(html: string): string {
  let n = 0;
  return html.replace(/<h2(\s[^>]*)?>/gi, (match, attrs: string | undefined) => {
    n += 1;
    if (attrs && /\sid=/.test(attrs)) return match;
    return `<h2${attrs ?? ""} id="sek-${n}">`;
  });
}

/** The headings of a sanitised document, in order — the table of contents. */
export function headingsOf(html: string): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  const re = /<h2[^>]*\sid="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const text = m[2].replace(/<[^>]*>/g, "").trim();
    if (text) out.push({ id: m[1], text });
  }
  return out;
}

/** Sanitised rich text for a block, ready for both the renderer and the ToC. */
export function legalHtml(block: CmsBlock, locale: string): string {
  return anchorHeadings(sanitizeRichText(lt(block.content?.html, locale)));
}

/** Re-exported so callers that only need the allowlist do not reach past this
 *  module into the sanitiser. */
export { sanitizeHtml };

/**
 * A `legal` section that holds a document, in the language of the page: its
 * own text when that language is active, otherwise a short notice (the
 * visitor-facing page, components/cms/legal-page.tsx, adds the way to the
 * Polish text and the PDF).
 *
 * THE DRAFT PREVIEW (/podglad, the builder's frame; ctx.draftPreview) is
 * drawn in the admin's interface language, which is not the language being
 * edited: an EN or DE admin would see only "coming soon" there, never the
 * draft. So there a language that is not active falls back to the Polish
 * text, with a line saying so and what visitors in that language see
 * instead. The public rendering is untouched.
 */
function LegalDocSection({ doc, locale, t, preview }: { doc: LegalDocContent; locale: string; t: CmsT; preview: boolean }) {
  const own = legalViewFor(doc, locale);
  const view = preview && own.mode === "soon" ? legalViewFor(doc, locale, true) : own;
  if (view.mode === "soon") {
    return (
      <div className="cms-center-x max-w-3xl" data-legal-soon>
        <p className="text-[15px] leading-relaxed text-muted">{t(view.polish ? "legal.soonBody" : "legal.pendingBody")}</p>
      </div>
    );
  }
  return (
    <div className="cms-center-x max-w-3xl text-left">
      {view.fallbackFrom && (
        <p className="mb-6 rounded-xl border border-dashed border-line px-4 py-3 text-[13px] leading-relaxed text-muted"
          data-legal-preview-polish={view.fallbackFrom}>
          {t("cms.legalPreviewPolish", { lang: view.fallbackFrom.toUpperCase() })}
        </p>
      )}
      <LegalText text={view.entry.text} lang={view.locale} />
    </div>
  );
}

/**
 * THE PICTURE BESIDE A SUBPAGE HEADER.
 *
 * One image is shown framed. Two are the product's own before/after: the
 * finished picture large, the photograph it was made from pinned over its
 * corner — what GrovBase does, shown rather than described, with files from
 * the media library rather than a stock illustration.
 *
 * Every box has its aspect reserved before an image arrives, so nothing on
 * the page moves when one does; the "przed" card stays inside the column on
 * a phone, so its tilt cannot widen the page.
 */
function PageHeroVisual({ after, before, alt, labels, media, priority }: {
  after: string; before: string | null; alt: string;
  labels: { before: string; after: string }; media: MediaIndex; priority: boolean;
}) {
  const chip = "absolute rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-sm";
  return (
    <div className={`relative mx-auto w-full max-w-[32rem] lg:mr-0 lg:max-w-[34rem] ${before ? "pb-10 pl-4 sm:pl-8" : ""}`}>
      <span aria-hidden className="pointer-events-none absolute inset-6 -z-10 rounded-[2.5rem] bg-[radial-gradient(closest-side,rgb(var(--accent)/0.30),transparent)] blur-2xl" />
      <div className="relative overflow-hidden rounded-[1.75rem] border border-line bg-surface shadow-[0_40px_90px_-48px_rgb(var(--accent)/0.8)]">
        <div className="relative aspect-square">
          <CmsImage url={after} alt={alt} meta={metaFor(media, after)} priority={priority}
            sizes="(max-width: 1023px) 92vw, 36rem" className="absolute inset-0 h-full w-full object-cover" />
        </div>
        {before && <span className={`${chip} right-3 top-3`}>{labels.after}</span>}
      </div>
      {before && (
        <>
          <div className="absolute bottom-0 left-0 w-[42%] -rotate-3 overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_24px_50px_-20px_rgb(0_0_0/0.55)] ring-4 ring-bg">
            <div className="relative aspect-square">
              <CmsImage url={before} alt="" meta={metaFor(media, before)} priority={priority}
                sizes="(max-width: 1023px) 40vw, 15rem" className="absolute inset-0 h-full w-full object-cover" />
            </div>
            <span className={`${chip} left-2 top-2`}>{labels.before}</span>
          </div>
          <span aria-hidden
            className="brand-gradient absolute bottom-[18%] left-[38%] flex h-11 w-11 items-center justify-center rounded-full text-white shadow-[0_10px_30px_-8px_rgb(var(--accent)/0.9)] ring-4 ring-bg">
            <Sparkles size={18} />
          </span>
        </>
      )}
    </div>
  );
}

/** What a contact tile shows as its address: the one typed, else the address
 *  inside a mailto:/tel: link, without its query (?subject=…). */
function shownAddress(item: CmsItem, href: string | null): string {
  const typed = (item.value ?? "").trim();
  if (typed) return typed;
  if (!href) return "";
  const m = /^(?:mailto|tel):([^?]+)/i.exec(href);
  if (!m) return "";
  // A stray "%" an admin typed is not an escape; decoding it must not throw
  // from inside a component, where the section's own try/catch cannot see it.
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

/** One quick-contact channel. A tile is one link — the whole card is the
 *  target, with the address spelled out so it can be copied by hand too. */
function ContactTile({ item, locale }: { item: CmsItem; locale: string }) {
  const href = mailOrTel(item.url) ?? internalOrHttps(item.url);
  const Icon = cmsIcon(item.icon) ?? Mail;
  const address = shownAddress(item, href);
  const inner = (
    <>
      <span aria-hidden
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-inset ring-accent/25">
        <Icon size={19} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-display text-[15px] font-semibold">{lt(item.title, locale)}</span>
        {item.description && (
          <span className="mt-1 block text-[13px] leading-relaxed text-muted">{lt(item.description, locale)}</span>
        )}
        {address && <span className="mt-2 block break-all text-[13.5px] font-semibold text-accent">{address}</span>}
      </span>
      {href && (
        <ArrowUpRight size={17} aria-hidden
          className="mt-0.5 shrink-0 text-faint transition-[color,transform] duration-200 group-hover:text-accent motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5" />
      )}
    </>
  );
  const className = "group flex h-full items-start gap-4 rounded-2xl border border-line bg-surface/80 p-4 transition-[border-color,box-shadow] duration-200 sm:p-5";
  if (!href) return <div className={className}>{inner}</div>;
  const interactive = `${className} hover:border-accent/40 hover:shadow-[0_20px_45px_-32px_rgb(var(--accent)/0.7)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-offset-2 focus-visible:ring-offset-bg`;
  if (href.startsWith("/") || href.startsWith("#")) return <Link href={href} className={interactive}>{inner}</Link>;
  const external = href.startsWith("https:");
  return (
    <a href={href} className={interactive}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
      {inner}
    </a>
  );
}

/** Stylised dashboard mock-up used when a hero has no media configured. */
function HeroMockup() {
  return (
    <div aria-hidden className="select-none rounded-3xl border border-line bg-surface p-4 shadow-2xl">
      <div className="flex items-center gap-1.5 pb-3">
        <span className="h-2.5 w-2.5 rounded-full bg-faint/50" />
        <span className="h-2.5 w-2.5 rounded-full bg-faint/35" />
        <span className="h-2.5 w-2.5 rounded-full bg-accent/70" />
      </div>
      <div className="flex gap-3">
        <div className="hidden w-24 shrink-0 space-y-2 rounded-xl bg-raised/70 p-2.5 sm:block">
          {[40, 60, 48, 56, 44].map((w, i) => (
            <div key={i} className={`h-2 rounded-full ${i === 0 ? "bg-accent/60" : "bg-line"}`} style={{ width: `${w}%` }} />
          ))}
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {["◆ 25", "12", "98%"].map((v, i) => (
              <div key={i} className="rounded-xl bg-raised/70 p-2.5">
                <div className="mb-1.5 h-1.5 w-3/5 rounded-full bg-line" />
                <p className={`font-display text-sm font-semibold ${i === 0 ? "text-accent" : ""}`}>{v}</p>
              </div>
            ))}
          </div>
          <div className="rounded-xl bg-raised/70 p-3">
            <div className="mb-2 h-1.5 w-1/3 rounded-full bg-line" />
            <div className="flex h-14 items-end gap-1">
              {[35, 55, 40, 70, 60, 85, 75, 95, 80, 100].map((h, i) => (
                <div key={i} className={`flex-1 rounded-sm ${i % 3 === 1 ? "bg-accent2/60" : "bg-accent/70"}`} style={{ height: `${h}%` }} />
              ))}
            </div>
          </div>
          <div className="grid grid-cols-4 gap-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="aspect-square rounded-lg bg-gradient-to-br from-accent/25 via-raised to-accent2/20" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
