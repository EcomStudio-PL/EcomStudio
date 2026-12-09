import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * GROVBASE LOGO — the single brand component for the whole product.
 *
 * Every pixel comes from the official master artwork in /public/brand,
 * downscaled losslessly from the supplied files and never redrawn, recoloured
 * or typeset in CSS:
 *
 *   logo-on-dark.png   — full lockup, ALL WHITE (symbol and wordmark)
 *   logo-on-light.png  — full lockup, gradient symbol + BLACK wordmark
 *   icon-on-dark.png   — the white symbol alone, transparent
 *   icon-on-light.png  — the gradient symbol alone, transparent
 *   app-icon.png       — the square gradient app icon (favicon / PWA source)
 *
 * Assets are named after the BACKGROUND they sit on, not the colour of their
 * own ink — "logo-on-dark" is the one you put on a dark header. On dark the
 * brand goes monochrome white, which is the master the designer supplied for
 * exactly that case; the gradient belongs to light surfaces and to the app
 * icon, where it has its own background to sit on.
 *
 * The two marks are cropped from their own lockups with the same box, so
 * light and dark are optically identical in size. Every variant is a real
 * file: no invert(), no blend mode, no filter, no recolouring. Which one
 * shows is pure CSS (`dark:`), so the right variant is already correct in the
 * server render — the theme can flip live with no flash, no hydration
 * mismatch and no second source of theme state. Width and height are fixed
 * from the true aspect ratio, so the logo never shifts layout and is never
 * stretched.
 */

/** Master geometry — used to derive width from a requested pixel height. */
const LOCKUP = 922 / 200;
const ICON = 337 / 256;

/**
 * Lighter copies of each master, for the browser to pick from (V4.01): the
 * same artwork downscaled with lanczos3 into lossless PNGs in
 * /public/brand/web (`<name>-<width>.png`). A 30px lockup on a 3× phone needs
 * ~414px, never the 922px master — the copies cut the logo from ~215 KB to
 * ~35 KB on a phone. The masters stay where they are and stay the `src`
 * fallback: e-mails and the newsletter link to them by URL.
 */
const COPIES = {
  "logo-on-light": { master: 922, widths: [320, 480] },
  "logo-on-dark": { master: 922, widths: [320, 480] },
  "icon-on-light": { master: 337, widths: [112, 176] },
  "icon-on-dark": { master: 337, widths: [112, 176] },
} as const;

/** `src` + `srcSet` + `sizes` for one variant shown `width` CSS px wide. */
function sources(name: keyof typeof COPIES, width: number, sizes?: string) {
  const { master, widths } = COPIES[name];
  return {
    src: `/brand/${name}.png`,
    srcSet: [...widths.map((w) => `/brand/web/${name}-${w}.png ${w}w`), `/brand/${name}.png ${master}w`].join(", "),
    sizes: sizes ?? `${width}px`,
  };
}

/** The symbol alone — compact chrome, collapsed rails, small surfaces. */
export function BrandMark({ size = 28, lazy = false }: {
  size?: number;
  /** V4.02: for a mark CSS hides at most widths (the topbar's stand-in below
   *  360 px) — lazy, so it is not preloaded and fetched where it never shows. */
  lazy?: boolean;
}) {
  const width = Math.round(size * ICON);
  const box = { height: size, width };
  return (
    <span className="inline-flex shrink-0 items-center" style={box} aria-hidden>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img {...sources("icon-on-light", width)} alt="" width={width} height={size}
        {...(lazy ? { loading: "lazy" as const } : {})}
        style={box} className="select-none object-contain dark:hidden" />
      {/* The dark variant waits for the dark theme (light is the default): a
          lazy image hidden by CSS is never fetched, nor preloaded by React. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img {...sources("icon-on-dark", width)} alt="" width={width} height={size} loading="lazy"
        style={box} className="hidden select-none object-contain dark:inline" />
    </span>
  );
}

/**
 * BRAND — the mark, or the full lockup, once.
 *
 * `markOnly` swaps in the symbol; `wordmarkClassName` can hide the lockup at
 * narrow widths (the mark then stands in), which is how the topbar keeps the
 * brand legible on a phone without ever painting it twice.
 */
export function Brand({
  href = "/", markOnly = false, height = 30, className, wordmarkClassName, markClassName,
  forceDark = false, imgClassName, sizes,
}: {
  href?: string;
  markOnly?: boolean;
  /** Rendered height of the lockup (or the mark) in px. */
  height?: number;
  className?: string;
  /**
   * Classes on the image itself, for a surface that needs the lockup to scale
   * with the viewport rather than sit at one pixel height. The geometry above
   * is an inline style — it has to be, so the logo reserves its space before
   * any CSS loads and never shifts the layout — so an override here must be
   * marked important (`lg:!h-…`) to win, and it has to set the WIDTH as well:
   * the box is `object-contain`, so overriding the height alone leaves the
   * lockup letterboxed inside the original width and the space is still
   * reserved. Both lockup variants take it.
   */
  imgClassName?: string;
  /** Responsive visibility for the lockup, e.g. "hidden sm:inline-flex". */
  wordmarkClassName?: string;
  /**
   * Responsive visibility for the MARK that stands in where the lockup is
   * hidden — and it has to be spelled out by the caller, not derived.
   *
   * `flipVisibility` below can compute it, and for the callers that already
   * rely on that it still does. But a class name built at runtime is a class
   * name Tailwind never saw while scanning the source, so it is never
   * generated: `min-[360px]:hidden` came out of the flip, matched nothing in
   * the stylesheet, and the mark stayed on screen NEXT TO the lockup. Any
   * variant not already used literally somewhere has to be written here.
   */
  markClassName?: string;
  /**
   * For surfaces that are dark whatever the theme says — the launch page
   * paints its own dark palette, so `dark:` never fires there and the LIGHT
   * lockup would put a black wordmark on a black photograph.
   */
  forceDark?: boolean;
  /**
   * The lockup's `sizes`, for a caller whose `imgClassName` draws it at
   * another width than `height` gives (default: that width in px) — so the
   * browser picks a copy sharp enough for the size it is really drawn at.
   */
  sizes?: string;
}) {
  const width = Math.round(height * LOCKUP);
  if (forceDark && !markOnly) {
    return (
      <Link href={href} aria-label="GrovBase" className={cn("inline-flex items-center", className)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img {...sources("logo-on-dark", width, sizes)} alt="" width={width} height={height}
          style={{ height, width }}
          className={cn("select-none object-contain", imgClassName)} />
      </Link>
    );
  }
  return (
    <Link href={href} aria-label="GrovBase" className={cn("inline-flex items-center", className)}>
      {markOnly ? (
        <BrandMark size={height} />
      ) : (
        <span className={cn("inline-flex items-center", wordmarkClassName)} aria-hidden>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img {...sources("logo-on-light", width, sizes)} alt="" width={width} height={height}
            style={{ height, width }}
            className={cn("select-none object-contain dark:hidden", imgClassName)} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img {...sources("logo-on-dark", width, sizes)} alt="" width={width} height={height} loading="lazy"
            style={{ height, width }}
            className={cn("hidden select-none object-contain dark:inline", imgClassName)} />
        </span>
      )}
      {/* A lockup hidden by `wordmarkClassName` leaves the mark in its place,
          so the brand is present at every width and duplicated at none. */}
      {!markOnly && wordmarkClassName && (
        <span className={cn("inline-flex items-center", markClassName ?? flipVisibility(wordmarkClassName))}>
          <BrandMark size={height} lazy />
        </span>
      )}
    </Link>
  );
}

/** "hidden sm:inline-flex" → "sm:hidden": show the mark exactly where the
 *  lockup is hidden, without every caller having to spell both out. */
function flipVisibility(cls: string): string {
  return cls
    .split(/\s+/)
    .map((c) => (c === "hidden" ? null : c.endsWith(":inline-flex") || c.endsWith(":inline") || c.endsWith(":flex")
      ? `${c.split(":")[0]}:hidden`
      : null))
    .filter(Boolean)
    .join(" ");
}
