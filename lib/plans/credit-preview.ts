/**
 * V4.04 — "Z tym pakietem stworzysz do": what a plan's credits buy, per tool.
 *
 * Pure and shared by the server (lib/server/pricing-page.ts) and the plan
 * cards. Nothing here is a price: every cost comes from the rows the tools
 * charge with (service_catalog, ai_models.pricing — read by the server), and
 * the per-session shot limit is the generator's own (lib/generator/studio.ts).
 * Each figure is one ALTERNATIVE use of the whole pool; they never add up.
 * A missing cost leaves its figure out rather than guessing it.
 */

/** The costs a preview is computed from, in credits (hundredths allowed). */
export type ToolCosts = {
  /** Packshot at 2K / 4K — the reference model's per-size price. */
  packshot2k: number | null;
  packshot4k: number | null;
  /** One thumbnail before any optional retouch (service_catalog tool_thumbnail). */
  thumbnail: number;
  /** GrovShot: the product analysis, once per session (prompt_generation)… */
  grovshotAnalysis: number;
  /** …plus one image at 2K per shot (grovshot_image_2k). */
  grovshotShot: number;
  /** Shots one session (= one product) may order. */
  grovshotMaxShots: number;
} | null;

export type GrovshotPlan = {
  /** Most images the pool pays for. */
  images: number;
  /** Sessions (products) needed for them: each one is analysed once. */
  sessions: number;
  /** Credits those sessions cost. */
  credits: number;
};

export type CreditPreview = {
  packshots: number | null;
  thumbnails: number | null;
  grovshot: GrovshotPlan | null;
};

/** Hundredths as integers, so 575 / 1.25 never meets 459.99999. */
const cents = (n: number) => Math.round(n * 100);
const valid = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/** How many times `cost` fits in `pool`, rounded down. */
export function fits(pool: number, cost: number | null | undefined): number | null {
  if (!valid(cost) || !Number.isFinite(pool) || pool < 0) return null;
  return Math.floor(cents(pool) / cents(cost));
}

/** A GrovShot session's price: the analysis plus each shot. */
export function grovshotSessionCost(shots: number, analysis: number, perShot: number): number {
  return (cents(analysis) + cents(perShot) * shots) / 100;
}

/**
 * The most GrovShot images `pool` buys. Every session is one product, is
 * analysed once and holds 1…maxShots shots. Trying every session count picks
 * the best split (full sessions first, then one shorter); on a tie the fewer
 * sessions win. Null when the pool does not cover a single one-shot session.
 */
export function grovshotMaxImages(pool: number, analysis: number, perShot: number, maxShots: number): GrovshotPlan | null {
  if (!valid(analysis) || !valid(perShot) || !Number.isInteger(maxShots) || maxShots < 1 || !Number.isFinite(pool)) return null;
  const p = cents(pool), a = cents(analysis), s = cents(perShot);
  let best: GrovshotPlan | null = null;
  for (let sessions = 1; sessions * (a + s) <= p; sessions++) {
    const images = Math.min(maxShots * sessions, Math.floor((p - sessions * a) / s));
    if (images < sessions) break;
    if (!best || images > best.images) best = { images, sessions, credits: (sessions * a + images * s) / 100 };
  }
  return best;
}

/** The three figures for a pool of credits. */
export function creditPreview(pool: number, costs: ToolCosts): CreditPreview | null {
  if (!costs || !Number.isFinite(pool) || pool <= 0) return null;
  return {
    packshots: fits(pool, costs.packshot2k),
    thumbnails: fits(pool, costs.thumbnail),
    grovshot: grovshotMaxImages(pool, costs.grovshotAnalysis, costs.grovshotShot, costs.grovshotMaxShots),
  };
}
