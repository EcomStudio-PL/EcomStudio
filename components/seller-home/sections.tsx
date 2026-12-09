import type { CSSProperties } from "react";
import { IntentLink as Link } from "@/components/home/intent-link";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  BEFORE_AFTER_SIZE, BANNER_FRAME, BANNER_PHONE_5_4, BANNER_TABLET_WIDE, SECTION_COPY, SESSIONS, SHOWCASE, THUMBNAILS, TOOL_TILE,
  industryKey, ratioOf,
  type MediaSrc, type PromoBannerDef,
} from "@/lib/seller-home-config";
import { resolveCta, sectionItem, tileState, type ResolvedCta } from "@/lib/home-layout";
import type { ItemStates } from "@/lib/seller-home-model";
import type { SellerHomeData } from "@/lib/server/seller-home";
import { BeforeAfter } from "./before-after";
import { homeSlot, iceImage, slotAlt, type HomeSlots, type IceImage } from "./ice-slot-image";
import { MediaSlot } from "./media-slot";
import { BannerMedia } from "./banner-media";
import { Rail } from "./rail";
import { GalleryCta, SectionHead, StatusBadge, ToolLink, TryLink, ctaMarks } from "./parts";
import { EditFlags, flagged, gridTiles, pairCards, toolTiles, type GridTile } from "./home-view";
import { FadeWindow } from "./fade-window";
import { SQUARE_BREAKPOINTS, fadeMask, masonryCut, squareRows, type WindowRatio } from "./grid-window";

type T = (key: string, vars?: Record<string, string | number>) => string;

const size = (t: T, w: number, h: number) => t("sellerHome.slot.size", { w, h });

/** A grid's tiles with their editor handle (`<list>:<id>` in data-home-item). */
const tag = (tiles: GridTile[], list: string): GridTile[] => tiles.map((x) => ({ ...x, id: `${list}:${x.id}` }));

/* ── 3. before / after ────────────────────────────────────────────────────*/

/**
 * One row of large before/after cards — a rail everywhere, showing as many
 * whole cards as the width allows (all six on a wide screen). The slider is
 * the picture; the CAPTION under it is the link to the tool, so dragging the
 * divider can never navigate. A tool that does not run keeps its card, and
 * its caption is plain text with a badge.
 *
 * A half an admin filled in the visual editor reaches the slider as a plain
 * <img> description (`before` / `after`, only when filled — an unfilled card
 * is handed exactly the props it always was); a config file still wins.
 */
export function BeforeAfterRow({ data, t, home, locale, lead = false }: {
  data: SellerHomeData; t: T; home?: HomeSlots; locale: string;
  /** The row is among the page's first sections: its first card loads first (V4.01). */
  lead?: boolean;
}) {
  // The layout's pairs: a hidden pair, or one whose tool a customer is not
  // offered, takes no place in the row.
  const cards = pairCards(data, t, locale);
  if (cards.length === 0) return null;
  const hint = size(t, BEFORE_AFTER_SIZE.width, BEFORE_AFTER_SIZE.height);
  /** A filled half (images only — the slider compares two stills). */
  const half = (media: MediaSrc): IceImage | undefined => {
    const slot = media.src ? undefined : homeSlot(home, media.configKey);
    return slot && home && slot.mediaType === "image" ? iceImage(slot, home.locale, media.alt) : undefined;
  };
  return (
    <section className="relative" aria-labelledby="seller-ba-title" data-seller-before-after>
      <SectionHead id="seller-ba-title" title={t(SECTION_COPY.beforeAfter.titleKey)} sub={t(SECTION_COPY.beforeAfter.subKey)} />
      <Rail label={t(SECTION_COPY.beforeAfter.titleKey)} prevLabel={t("sellerHome.carousel.prev")} nextLabel={t("sellerHome.carousel.next")}
        role={t("sellerHome.carousel.role")} landmark={false} arrowTop="calc(50% - 1.4rem)"
        className="[--rail-cols:1.3] [--rail-gap:10px] sm:[--rail-cols:2.4] sm:[--rail-gap:12px] lg:[--rail-cols:4] lg:[--rail-gap:14px] xl:[--rail-cols:5] 2xl:[--rail-cols:6]">
        {cards.map((card, i) => {
          const state = card.state;
          const name = card.name;
          const before = half(card.media.before);
          const after = half(card.media.after);
          return (
            <article key={card.id} className={cn("min-w-0", flagged(card.flags))} data-ba-card={card.key} data-home-item={`beforeAfter:${card.id}`}>
              <div className="relative overflow-hidden rounded-xl ring-1 ring-inset ring-[rgb(var(--glass-border)/0.14)]">
                <EditFlags flags={card.flags} t={t} />
                <BeforeAfter pair={card.media} ratio={ratioOf(BEFORE_AFTER_SIZE)} tone={i * 2} priority={lead && i === 0}
                  // The picture opens the card's tool on a click (never in „Edytuj stronę”, where a click edits).
                  href={!data.editing && state.status === "live" ? state.href : undefined}
                  {...(before ? { before } : {})} {...(after ? { after } : {})}
                  sizes="(max-width: 639px) 76vw, (max-width: 1023px) 40vw, 20vw"
                  labels={{
                    before: t("sellerHome.before"), after: t("sellerHome.after"),
                    slider: t("sellerHome.ba.slider", { name }),
                    emptyBefore: t("sellerHome.slot.before"), emptyAfter: t("sellerHome.slot.after"), hint,
                  }} />
              </div>
              <ToolLink state={state} data-ba-link={card.item}
                className="group mt-2 flex min-w-0 items-center gap-1.5 px-0.5">
                <span className="min-w-0">
                  <span className={cn("block truncate text-[13px] font-semibold leading-tight text-ink",
                    state.status === "live" && "group-hover:text-accent-strong dark:group-hover:text-accent")}>{name}</span>
                  <span className="mt-0.5 block truncate text-[12px] text-muted">{t(industryKey(card.industry))}</span>
                </span>
                <StatusBadge status={state.status} t={t} className="ml-auto" />
              </ToolLink>
            </article>
          );
        })}
      </Rail>
    </section>
  );
}

/* ── 4 / 6 / 10. the banners ──────────────────────────────────────────────*/

/** The empty banner's own art — the old GrovBase banner: the page's surface
 *  lit by soft brand light (a different fall of light per banner). */
const BANNER_TONES: readonly string[] = [
  "radial-gradient(40rem 18rem at 50% 118%, rgb(var(--accent) / 0.28), transparent 70%), radial-gradient(30rem 16rem at 8% -10%, rgb(var(--violet) / 0.24), transparent 70%), radial-gradient(30rem 16rem at 92% -10%, rgb(var(--accent-glow) / 0.20), transparent 70%)",
  "radial-gradient(36rem 18rem at 100% 50%, rgb(var(--violet) / 0.26), transparent 70%), radial-gradient(34rem 16rem at 0% 110%, rgb(var(--accent) / 0.24), transparent 70%), radial-gradient(26rem 14rem at 40% -20%, rgb(var(--accent-glow) / 0.16), transparent 70%)",
  "radial-gradient(36rem 18rem at 0% 40%, rgb(var(--accent-glow) / 0.22), transparent 70%), radial-gradient(34rem 18rem at 100% 100%, rgb(var(--violet) / 0.26), transparent 70%), radial-gradient(28rem 14rem at 60% -20%, rgb(var(--accent) / 0.18), transparent 70%)",
];

/**
 * The banner's background dimming over a picture or clip, as a share of the
 * shipped gradient (crop.ov, 27.11.2026): 100 % (or nothing saved) = exactly
 * the gradient every banner has always had; 0 % = none at all. Opacity of
 * the gradient layer alone — the copy and the button never fade with it.
 */
export function bannerOverlay(ov: number | undefined): CSSProperties | undefined {
  if (ov === undefined || ov === 100 || !Number.isFinite(ov)) return undefined;
  return { opacity: Math.min(100, Math.max(0, ov)) / 100 };
}

/**
 * PROMO BANNER — one reusable wide banner: a picture or a clip behind, and an
 * optional badge, short title, one-line subtitle and one button, centred.
 *
 * THREE DEVICES (27.11.2026; 04.12.2026), the banners' own breakpoints:
 *   desktop ≥ 1024   80 : 17 (2400 × 510)  — the desktop file;
 *   tablet 768–1023  5 : 4 (1350 × 1080) by default — its own file, else the
 *                    phone file, else the desktop's, always in 5 : 4; or the
 *                    desktop's 80 : 17 (1600 × 340) when the admin chose it;
 *   phone   < 768    1 : 1 or 5 : 4, as the admin chose — its own file, else
 *                    the desktop file (./banner-media.tsx).
 * In the 80 : 17 band the copy is FLUID (clamp() over container units — the
 * frame is the container): it scales with the band and always fits its
 * middle, in every language, nothing hidden or cut. The phone is unchanged.
 * The button is drawn only while its target runs.
 *
 * With media the copy is white over a scrim whose strength the admin sets
 * (bannerOverlay); with none yet the banner is the old GrovBase banner — the
 * surface lit by brand light, a gradient title — finished, quiet, and never
 * louder than a real picture would be. "Media" is the config's file OR the
 * picture / clip an admin assigned in the visual editor.
 */
export function PromoBanner({ def, items, t, home, item, cta }: {
  def: PromoBannerDef; items: ItemStates; t: T; home?: HomeSlots;
  /** The tool the banner presents, as the layout says (default: the config's). */
  item?: string | null;
  /** Its button as the layout resolved it (lib/home-layout.ts resolveCta):
   *  null = no button (hidden, or its target not offered); absent = the
   *  config's button to the presented tool. */
  cta?: ResolvedCta | null;
}) {
  const tool = item === undefined ? def.item : item;
  const state = tool ? items[tool] : null;
  // A banner about a tool this viewer may not see (switched off, off /tools)
  // is not drawn at all — it would advertise something that is not there.
  if (tool && !state) return null;
  const live = state?.status === "live";
  const button = cta !== undefined ? cta
    : def.ctaKey && state ? { href: state.href, status: state.status, key: state.key, label: t(def.ctaKey) } : null;
  const marks = button ? ctaMarks(button) : null;
  const assigned = def.media.src ? undefined : homeSlot(home, def.media.configKey);
  const hasMedia = Boolean(def.media.src) || Boolean(assigned);
  const title = def.titleKey ? t(def.titleKey) : null;
  const label = title ?? t("sellerHome.promo.label");
  const phone = assigned?.crop?.pr === "5:4" ? BANNER_PHONE_5_4 : BANNER_FRAME.phone;
  // The tablet frame: 5:4, or the desktop's band when the admin chose it.
  const wideTablet = assigned?.crop?.tr === "80:17";
  const tablet = wideTablet ? BANNER_TABLET_WIDE : BANNER_FRAME.tablet;
  /** Classes per device: the band's (fluid) from md on a wide tablet, else from lg. */
  const fit = (roomy: string, bandMd: string, bandLg: string) => (wideTablet ? bandMd : cn(roomy, bandLg));
  return (
    <section className="relative" aria-label={label} data-promo={def.key}>
      <div data-promo-frame data-promo-tablet={wideTablet ? "80:17" : "5:4"} className={cn(
        "relative isolate aspect-[var(--ar-phone)] overflow-hidden rounded-2xl [container-type:inline-size] md:aspect-[var(--ar-tablet)] lg:aspect-[var(--ar-wide)]",
        !hasMedia && "border border-[rgb(var(--accent)/0.26)] bg-surface",
      )} style={{
        "--ar-phone": ratioOf(phone), "--ar-tablet": ratioOf(tablet), "--ar-wide": ratioOf(BANNER_FRAME.wide),
      } as CSSProperties}>
        {hasMedia ? (
          <>
            {assigned && home
              ? (
                <span className="absolute inset-0 isolate overflow-hidden" data-media-slot="global" data-config-key={def.media.configKey}>
                  <BannerMedia slot={assigned} locale={home.locale} alt={def.media.alt} label={label} />
                </span>
              )
              : <MediaSlot media={def.media} fill sizes="100vw" label={label} hint="" home={home} />}
            {/* Legibility: darker at the edges and behind the centred copy. */}
            <span aria-hidden data-promo-overlay style={bannerOverlay(assigned?.crop?.ov)}
              className="pointer-events-none absolute inset-0 bg-[radial-gradient(70%_90%_at_50%_50%,rgb(0_0_0/0.42),rgb(0_0_0/0.18)_70%,rgb(0_0_0/0.35))]" />
          </>
        ) : (
          <span aria-hidden className="absolute inset-0" style={{ background: BANNER_TONES[def.tone % BANNER_TONES.length] }} data-media-slot="empty" data-config-key={def.media.configKey}>
            <span className="absolute inset-0 opacity-[0.5] [background-image:linear-gradient(rgb(var(--accent)/0.07)_1px,transparent_1px),linear-gradient(90deg,rgb(var(--accent)/0.07)_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(60%_80%_at_50%_50%,black,transparent)]" />
            <span className="absolute bottom-2.5 right-3 text-[10px] tabular-nums text-faint">
              {t("sellerHome.slot.banner")} · <span className="md:hidden">{size(t, phone.width, phone.height)}</span>
              <span className="max-md:hidden lg:hidden">{size(t, tablet.width, tablet.height)}</span>
              <span className="max-lg:hidden">{size(t, BANNER_FRAME.wide.width, BANNER_FRAME.wide.height)}</span>
            </span>
          </span>
        )}
        {/* The copy lets pointers through to the clip; only its button takes them.
            A 5:4 tablet has room: larger copy. The 80:17 band (desktop, or a
            tablet set to it) sizes everything from the band's own width. */}
        <div className={cn(
          "pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center sm:gap-2.5",
          fit("md:gap-3 md:px-10", "md:gap-[clamp(3px,0.85cqw,14px)] md:px-[5%]", "lg:gap-[clamp(3px,0.85cqw,14px)] lg:px-[5%]"),
          hasMedia ? "text-white" : "text-ink",
        )}>
          {def.badgeKey && (
            <span className={cn(
              "rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] backdrop-blur-sm",
              fit("md:px-3 md:text-[11.5px]",
                "md:px-[clamp(7px,0.9cqw,14px)] md:py-[clamp(1px,0.3cqw,5px)] md:text-[clamp(8.5px,0.8cqw,12px)]",
                "lg:px-[clamp(7px,0.9cqw,14px)] lg:py-[clamp(1px,0.3cqw,5px)] lg:text-[clamp(8.5px,0.8cqw,12px)]"),
              hasMedia
                ? "bg-white/15 ring-1 ring-white/30"
                : "bg-[rgb(var(--accent)/0.10)] text-accent-strong ring-1 ring-[rgb(var(--accent)/0.30)] dark:text-accent",
            )}>
              {t(def.badgeKey)}
            </span>
          )}
          {title && (
            <h2 className={cn(
              "max-w-[22ch] text-balance font-display text-[24px] font-bold uppercase leading-[1.02] tracking-[-0.01em] sm:text-[30px]",
              fit("md:max-w-[20ch] md:text-[clamp(28px,4.6cqw,46px)]",
                "md:max-w-[30ch] md:text-[clamp(15px,2.4cqw,40px)]",
                "lg:max-w-[30ch] lg:text-[clamp(15px,2.4cqw,40px)]"),
              hasMedia
                ? "drop-shadow-[0_2px_12px_rgb(0_0_0/0.25)]"
                : "bg-[linear-gradient(100deg,rgb(var(--accent-glow)),rgb(var(--accent))_48%,rgb(var(--violet)))] bg-clip-text text-transparent",
            )}>
              {title}
            </h2>
          )}
          {def.subKey && (
            <p className={cn("max-w-[46ch] text-balance text-[13px] sm:text-[14px]",
              fit("md:max-w-[40ch] md:text-[clamp(15px,2cqw,19px)]",
                "md:max-w-[64ch] md:text-[clamp(10.5px,1.05cqw,16px)] md:leading-snug",
                "lg:max-w-[64ch] lg:text-[clamp(10.5px,1.05cqw,16px)] lg:leading-snug"),
              hasMedia ? "text-white/85" : "font-medium text-muted")}>
              {t(def.subKey)}
            </p>
          )}
          {/* Not running: no button — the badge says why. */}
          {state && !live && <StatusBadge status={state.status} t={t} className="mt-1" />}
          {button?.status === "live" && marks && (
            <Link href={button.href} data-promo-cta={def.key} {...marks.attrs}
              className={cn(marks.dim,
                "pointer-events-auto mt-1 inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-5 text-[13.5px] font-semibold transition-transform duration-200 hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0",
                fit("md:mt-2 md:h-11 md:px-6 md:text-[14.5px]",
                  "md:mt-[clamp(0px,0.3cqw,6px)] md:h-[clamp(26px,3.1cqw,48px)] md:gap-[clamp(4px,0.5cqw,8px)] md:px-[clamp(12px,1.7cqw,28px)] md:text-[clamp(11px,1.05cqw,16px)]",
                  "lg:mt-[clamp(0px,0.3cqw,6px)] lg:h-[clamp(26px,3.1cqw,48px)] lg:gap-[clamp(4px,0.5cqw,8px)] lg:px-[clamp(12px,1.7cqw,28px)] lg:text-[clamp(11px,1.05cqw,16px)]"),
                hasMedia
                  ? "bg-white text-[rgb(32_22_45)] shadow-[0_10px_26px_-12px_rgb(0_0_0/0.6)]"
                  : "cta",
              )}>
              {button.label}
              <ArrowRight size={15} aria-hidden />
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

/* ── the fading masonry gallery (Showcase, Sesje) ─────────────────────────*/

/**
 * A masonry of slots that FADES into whatever is behind it: the window shows
 * a fixed share of the gallery (its own aspect-ratio per breakpoint, so the
 * height never depends on what loaded), the last row melts away under a
 * mask, and one button can sit centred on that fade. CSS columns keep every
 * tile in its own shape — nothing is stretched or cropped to fit a grid.
 */
function FadeGallery({ tiles, label, cols, colCounts, window: frame, cta, sizes, toneOffset = 0, home, t }: {
  tiles: readonly GridTile[];
  /** Name of a tile in the empty state ("Miniaturka", "Sesja"). */
  label: string;
  /** column-count per breakpoint (classes)… */
  cols: string;
  /** …and the same as numbers (the server's first guess of a cut). */
  colCounts: { base: number; sm: number; lg: number };
  /** The most the window shows, width:height per breakpoint. */
  window: { base: WindowRatio; sm: WindowRatio; lg: WindowRatio };
  cta?: React.ReactNode;
  sizes: string;
  toneOffset?: number;
  /** Tiles filled in the visual editor (absent = none). */
  home?: HomeSlots;
  t: T;
}) {
  // Nothing to show (every photo hidden): no window, no fade — the button alone.
  if (tiles.length === 0) return cta ? <div className="flex justify-center py-2" data-fade-cta>{cta}</div> : null;
  const h = (r: WindowRatio) => `calc(100cqw * ${r[1]} / ${r[0]})`;
  const style = { "--fw-h": h(frame.base), "--fw-h-sm": h(frame.sm), "--fw-h-lg": h(frame.lg) } as CSSProperties;
  const media = tiles.map((x) => x.media);
  const initialCut = masonryCut(media, colCounts.base, frame.base) || masonryCut(media, colCounts.sm, frame.sm) || masonryCut(media, colCounts.lg, frame.lg);
  return (
    <FadeWindow initialCut={initialCut} style={style} cta={cta}
      frameClassName="max-h-[var(--fw-h)] sm:max-h-[var(--fw-h-sm)] lg:max-h-[var(--fw-h-lg)]">
      <div className={cn("gap-2 sm:gap-2.5", cols)}>
        {tiles.map((tile, i) => (
          <div key={tile.id} className={cn("relative mb-2 break-inside-avoid overflow-hidden rounded-xl sm:mb-2.5", flagged(tile.flags))}
            data-home-item={tile.id}>
            <MediaSlot media={tile.media} tone={i + toneOffset} sizes={sizes} home={home} refKey={tile.refKey}
              label={`${label} ${String(i + 1).padStart(2, "0")}`} hint={size(t, tile.media.width, tile.media.height)} />
            <EditFlags flags={tile.flags} t={t} />
          </div>
        ))}
      </div>
    </FadeWindow>
  );
}

/* ── 5. the showcase ──────────────────────────────────────────────────────*/

/**
 * A wide premium panel: the tool shown big on the left (a clip, ideally),
 * twelve of its results on the right fading into the panel, one button. No
 * heading, no paragraph — the pictures make the case.
 */
export function Showcase({ data, t, home, locale = "pl" }: { data: SellerHomeData; t: T; home?: HomeSlots; locale?: string }) {
  const tool = sectionItem(data.layout, "showcase");
  const state = tool ? data.items[tool] : undefined;
  if (!state) return null;
  const cta = resolveCta(data.layout, "showcase", data.items, t, locale, data.editing);
  const visual = SHOWCASE.visual;
  // 04.12.2026: the big tile's own tablet file (768–1023 px), shown WHOLE —
  // a finished graphic with its own text, never cropped; none = as before.
  const visualSlot = home ? homeSlot(home, visual.configKey) : undefined;
  const tabletFile = visualSlot && visualSlot.mediaType === "image" ? visualSlot.tablet : undefined;
  return (
    <section className="relative overflow-hidden rounded-3xl border border-[rgb(var(--glass-border)/0.16)] bg-[rgb(var(--surface)/0.62)] p-2 shadow-[0_24px_60px_-40px_rgb(var(--accent)/0.6)] sm:p-2.5"
      aria-label={t("sellerHome.showcase.label")} data-seller-showcase>
      <div className="grid gap-2 sm:gap-2.5 lg:grid-cols-[2fr_3fr]">
        <div className="relative aspect-[var(--ar-phone)] overflow-hidden rounded-2xl sm:aspect-[var(--ar-tablet)] lg:aspect-auto"
          style={{ "--ar-phone": ratioOf(SHOWCASE.frame.phone), "--ar-tablet": ratioOf(SHOWCASE.frame.tablet) } as CSSProperties}>
          <div className={cn("absolute inset-0", tabletFile && "md:max-lg:hidden")}>
            <MediaSlot media={visual} fill tone={2} sizes="(max-width: 1023px) 100vw, 40vw" home={home}
              label={t("sellerHome.slot.showcase")} hint={size(t, visual.width, visual.height)} />
          </div>
          {tabletFile && visualSlot && home && (
            // eslint-disable-next-line @next/next/no-img-element -- a library file, painted whole
            <img src={tabletFile} alt={slotAlt(visualSlot, home.locale)} loading="lazy" decoding="async" data-showcase-tablet=""
              className="absolute inset-0 hidden h-full w-full object-contain md:max-lg:block" />
          )}
          <StatusBadge status={state.status} t={t} className="absolute left-3 top-3" />
        </div>
        <FadeGallery tiles={tag(gridTiles("showcase", data), "showcase")} label={t("sellerHome.slot.result")}
          cols="columns-2 sm:columns-3" colCounts={{ base: 2, sm: 3, lg: 3 }} window={{ base: [2, 2.4], sm: [3, 2.7], lg: [3, 2.7] }}
          sizes="(max-width: 639px) 46vw, (max-width: 1023px) 31vw, 19vw" toneOffset={3} home={home} t={t}
          cta={cta ? <GalleryCta state={cta} label={cta.label} /> : null} />
      </div>
    </section>
  );
}

/* ── 7. Miniaturki ────────────────────────────────────────────────────────*/

/**
 * Miniaturki's own gallery: an even grid of SQUARE thumbnails, as a
 * marketplace shows them — 5 columns on a desktop, 3 on a tablet, 2 on a
 * phone; every tile 1:1, every gap the same. The window is exactly whole rows
 * tall (4 on a desktop — all twenty — 3 below), worked out from its own width
 * (container units), so it never depends on what loaded; the rows past it
 * stay in the page, under the fade. The last row melts into whatever is
 * behind the section — a mask, so it is the real page background in either
 * theme — and the button sits on that fade.
 */
function SquareGallery({ tiles, label, cta, home, t }: {
  tiles: readonly GridTile[];
  label: string;
  cta: React.ReactNode;
  /** Tiles filled in the visual editor (absent = none). */
  home?: HomeSlots;
  t: T;
}) {
  // Every photo hidden: no grid, no fade, no empty box — the button alone.
  if (tiles.length === 0) return <div className="flex justify-center py-2" data-square-cta>{cta}</div>;
  // Rows and fade from the tiles this viewer gets, per breakpoint (2 / 3 / 5
  // columns, at most 3 / 3 / 4 rows): the window ends with the last row
  // there is, the fade lies on the last shown row, one row has none.
  const [r, rSm, rLg] = SQUARE_BREAKPOINTS.map((b) => squareRows(tiles.length, b.cols, b.max));
  const style = {
    "--sq-r": r, "--sq-r-sm": rSm, "--sq-r-lg": rLg,
    "--sq-mask": fadeMask(r), "--sq-mask-sm": fadeMask(rSm), "--sq-mask-lg": fadeMask(rLg),
  } as CSSProperties;
  // With a fade the button lies over it, as always; without one (a single
  // row) it sits under the photos with an ordinary gap.
  const ctaAt = cn(
    r >= 2 ? "absolute inset-x-0 bottom-[5%] mt-0" : "relative inset-auto mt-3",
    rSm >= 2 ? "sm:absolute sm:inset-x-0 sm:bottom-[5%] sm:mt-0" : "sm:relative sm:inset-auto sm:mt-3",
    rLg >= 2 ? "lg:absolute lg:inset-x-0 lg:bottom-[5%] lg:mt-0" : "lg:relative lg:inset-auto lg:mt-3",
  );
  return (
    <div className="relative [container-type:inline-size]">
      <div data-square-gallery style={style}
        className={cn(
          "relative overflow-hidden [--sq-cols:2] [--sq-gap:8px] [--sq-rows:var(--sq-r)] sm:[--sq-cols:3] sm:[--sq-gap:10px] sm:[--sq-rows:var(--sq-r-sm)] lg:[--sq-cols:5] lg:[--sq-rows:var(--sq-r-lg)]",
          "h-[calc(var(--sq-rows)_*_((100cqw_-_(var(--sq-cols)_-_1)_*_var(--sq-gap))_/_var(--sq-cols))_+_(var(--sq-rows)_-_1)_*_var(--sq-gap))]",
          // The fade starts where the last shown row does (grid-window.ts).
          "[mask-image:var(--sq-mask)] sm:[mask-image:var(--sq-mask-sm)] lg:[mask-image:var(--sq-mask-lg)]",
        )}>
        <div className="grid grid-cols-[repeat(var(--sq-cols),minmax(0,1fr))] gap-[var(--sq-gap)]">
          {tiles.map((tile, i) => (
            <div key={tile.id} className={cn("relative overflow-hidden rounded-xl", flagged(tile.flags))} data-square-tile data-home-item={tile.id}>
              <MediaSlot media={tile.media} ratio="1/1" tone={i} home={home} refKey={tile.refKey}
                sizes="(max-width: 639px) 46vw, (max-width: 1023px) 31vw, 19vw"
                label={`${label} ${String(i + 1).padStart(2, "0")}`} hint={size(t, tile.media.width, tile.media.height)} />
              <EditFlags flags={tile.flags} t={t} />
            </div>
          ))}
        </div>
      </div>
      <div className={cn("z-[1] flex justify-center", ctaAt)} data-square-cta>{cta}</div>
    </div>
  );
}

export function ThumbnailsSection({ data, t, home, locale = "pl" }: { data: SellerHomeData; t: T; home?: HomeSlots; locale?: string }) {
  const tool = sectionItem(data.layout, "thumbnails");
  const state = tool ? data.items[tool] : undefined;
  // The section is its tool's: gone when the viewer may not see it.
  if (!state) return null;
  // Its two buttons are independent (heading / under the gallery).
  const head = resolveCta(data.layout, "thumbnails.head", data.items, t, locale, data.editing);
  const below = resolveCta(data.layout, "thumbnails.gallery", data.items, t, locale, data.editing);
  return (
    <section className="relative" aria-labelledby="seller-thumbs-title" data-seller-thumbnails>
      <SectionHead id="seller-thumbs-title" title={t(THUMBNAILS.titleKey)} sub={t(THUMBNAILS.subKey)}
        action={head ? <TryLink state={head} label={head.label} /> : undefined} />
      <SquareGallery tiles={tag(gridTiles("thumbnails", data), "thumbnails")} label={t("sellerHome.slot.thumbnail")} home={home} t={t}
        cta={below ? <GalleryCta state={below} label={below.label} /> : null} />
    </section>
  );
}

/* ── 8. Sesje produktowe ──────────────────────────────────────────────────*/

export function SessionsSection({ data, t, home, locale = "pl" }: { data: SellerHomeData; t: T; home?: HomeSlots; locale?: string }) {
  const items = data.items;
  const studio = items[SESSIONS.studio.item];
  const outdoor = items[SESSIONS.outdoor.item];
  // Both tools out of this viewer's reach: the section has nothing to open.
  if (!studio && !outdoor) return null;
  const button = (state: ResolvedCta | null, primary: boolean) => {
    // A button hidden, or whose tool this viewer may not see, is not drawn,
    // not even greyed out.
    if (!state) return null;
    const label = state.label;
    const m = ctaMarks(state);
    if (state.status === "live") {
      return (
        <Link href={state.href} data-session-cta={state.key} {...m.attrs}
          className={cn(m.dim,
            "inline-flex h-9 items-center justify-center rounded-full px-4 text-[13px] font-semibold transition-colors",
            primary
              ? "cta [--accent:var(--accent-strong)]"
              : "border border-[rgb(var(--accent)/0.55)] text-accent-strong hover:bg-[rgb(var(--accent)/0.08)] dark:text-accent",
          )}>
          {label}
        </Link>
      );
    }
    // Not running: drawn, with its badge, and not a link.
    return (
      <span aria-disabled="true" className="inline-flex h-9 cursor-default items-center gap-1.5 rounded-full border border-line px-4 text-[13px] font-semibold text-faint">
        {label}
        <StatusBadge status={state.status} t={t} />
      </span>
    );
  };
  return (
    <section className="relative overflow-hidden rounded-3xl border border-[rgb(var(--glass-border)/0.16)] bg-raised p-3 sm:p-4 lg:p-5"
      aria-labelledby="seller-sessions-title" data-seller-sessions>
      <span aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_50%_at_100%_0%,rgb(var(--accent)/0.10),transparent_70%),radial-gradient(50%_40%_at_0%_100%,rgb(var(--violet)/0.10),transparent_70%)]" />
      <div className="relative mb-3 flex flex-col gap-3 sm:mb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h2 id="seller-sessions-title" className="font-display text-[13px] font-bold uppercase tracking-[0.07em] text-ink sm:text-[14px]">
            {t(SESSIONS.titleKey)}
          </h2>
          <p className="mt-0.5 text-[12px] text-muted sm:text-[12.5px]">{t(SESSIONS.subKey)}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {button(resolveCta(data.layout, "sessions.studio", items, t, locale, data.editing), true)}
          {button(resolveCta(data.layout, "sessions.outdoor", items, t, locale, data.editing), false)}
        </div>
      </div>
      <div className="relative">
        <FadeGallery tiles={tag(gridTiles("sessions", data), "sessions")} label={t("sellerHome.slot.session")}
          cols="columns-2 sm:columns-3 lg:columns-4" colCounts={{ base: 2, sm: 3, lg: 4 }} window={{ base: [2, 2.9], sm: [3, 3], lg: [4, 2.75] }}
          sizes="(max-width: 639px) 46vw, (max-width: 1023px) 31vw, 24vw" toneOffset={1} home={home} t={t} />
      </div>
    </section>
  );
}

/* ── 9. three featured tools ──────────────────────────────────────────────*/

export function FeaturedTools({ data, t, locale }: { data: SellerHomeData; t: T; locale: string }) {
  const cards = toolTiles("featured", data, t, locale, TOOL_TILE);
  if (cards.length === 0) return null;
  const hint = size(t, TOOL_TILE.width, TOOL_TILE.height);
  return (
    <section className="relative" aria-labelledby="seller-featured-title" data-seller-featured>
      <SectionHead id="seller-featured-title" title={t(SECTION_COPY.featured.titleKey)} sub={t(SECTION_COPY.featured.subKey)} />
      <Rail label={t(SECTION_COPY.featured.titleKey)} prevLabel={t("sellerHome.carousel.prev")} nextLabel={t("sellerHome.carousel.next")}
        role={t("sellerHome.carousel.role")} landmark={false} arrowTop="calc(50% - 1.5rem)"
        className="[--rail-cols:1.15] [--rail-gap:10px] sm:[--rail-cols:2.2] sm:[--rail-gap:12px] lg:[--rail-cols:3] lg:[--rail-gap:14px]">
        {cards.map((card, i) => {
          const state = card.state;
          const live = state.status === "live";
          const name = card.name;
          const slot = data.toolSlots[card.item];
          return (
            // Hover lift, rim and zoom only on a card that opens — an inert
            // card must not look clickable.
            <ToolLink key={card.id} state={state} ariaLabel={name} data-featured={card.item} data-home-item={`featured:${card.id}`}
              className={cn("group block min-w-0 rounded-2xl outline-offset-2", flagged(card.flags),
                live && "transition-transform duration-300 hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0")}>
              <span className={cn("relative block overflow-hidden rounded-2xl ring-1 ring-inset ring-[rgb(var(--glass-border)/0.14)]",
                live && "transition-[box-shadow] duration-300 group-hover:shadow-[0_0_0_1.5px_rgb(var(--accent)/0.55),0_20px_40px_-22px_rgb(var(--accent)/0.7)]")}>
                <MediaSlot media={card.media} ratio={ratioOf(TOOL_TILE)} tone={i + 2}
                  admin={slot ? { slot, slots: data.slots } : null} dim={!live}
                  label={name} hint={hint} sizes="(max-width: 639px) 86vw, (max-width: 1023px) 44vw, 32vw"
                  className={cn(live && "transition-transform duration-700 ease-out group-hover:scale-[1.04] motion-reduce:transition-none motion-reduce:group-hover:scale-100")} />
                <StatusBadge status={state.status} t={t} className="absolute left-2.5 top-2.5" />
                <EditFlags flags={card.flags} t={t} />
              </span>
              <span className="mt-2 block truncate px-0.5 text-[14px] font-semibold leading-tight text-ink">{name}</span>
              <span className="mt-0.5 block truncate px-0.5 text-[12.5px] text-muted">{card.sub}</span>
            </ToolLink>
          );
        })}
      </Rail>
    </section>
  );
}
