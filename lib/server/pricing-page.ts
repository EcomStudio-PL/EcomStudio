import "server-only";
import type { Client } from "@/lib/services/workspace";
import { getCurrentWorkspace } from "@/lib/services/workspace";
import { parsePlanCapabilities } from "@/lib/plans/capabilities";
import { annualSavingPct } from "@/lib/plans/pricing";
import { paymentsEnabled } from "@/lib/stripe/config";
import { sellable } from "@/lib/server/stripe-pricing";
import { requireActivePaidPlan, topupPlanContext, type TopupGate } from "@/lib/server/billing";
import {
  PRICING_OFFER, annualOnSale, premiereExpiredFor, premiereState,
  type PricingOffer,
} from "@/lib/server/pricing-offer";
import { TOPUP_CURRENCY, TOPUP_LIMITS } from "@/lib/plans/topup-price";
import { usdPlnRate, type FxRate } from "@/lib/server/fx";
import { PRICING_PAGE } from "@/components/plan/pricing-config";
import { readCardsDoc, type PricingCardsDoc } from "@/components/plan/card-features";
import { planChangesEnabled } from "@/lib/server/plan-change";
import { stripePublishableKey } from "@/lib/stripe/publishable";
import { GROVSHOT_SERVICES } from "@/lib/server/tool-prices";
import { SHOTS_MAX } from "@/lib/generator/studio";
import type { ToolCosts } from "@/lib/plans/credit-preview";
import type {
  PlanChangeView, PricingPackView, PricingPageData, PricingPlanView, PricingTierView, PricingViewer,
} from "@/components/plan/pricing-types";

/** The statuses that make a second subscription a double charge — the same
 *  set `beginSubscription` refuses on. */
const LIVE_STATUSES = ["active", "trialing", "past_due"];

const PLAN_COLUMNS = "id, slug, name, description, price_cents, annual_price_cents, currency, monthly_credits, bonus_credits, featured, features, stripe_price_id_monthly, stripe_price_id_annual, stripe_price_monthly_cents, stripe_price_annual_cents, stripe_sync_status";
const PACK_COLUMNS = "id, credits, bonus_credits, price_cents, currency, stripe_price_id, stripe_price_cents, stripe_sync_status";

export type PlanRow = {
  id: string; slug: string; name: string; description: string | null;
  price_cents: number; annual_price_cents: number | null; currency: string;
  monthly_credits: number; bonus_credits: number; featured: boolean; features: unknown;
  stripe_price_id_monthly: string | null; stripe_price_id_annual: string | null;
  stripe_price_monthly_cents: number | null; stripe_price_annual_cents: number | null;
  stripe_sync_status: string | null;
};
export type PackRowFull = {
  id: string; credits: number; bonus_credits: number; price_cents: number; currency: string;
  stripe_price_id: string | null; stripe_price_cents: number | null; stripe_sync_status: string | null;
};

/** What the page knows about the person looking — nothing for a visitor. */
export type ViewerFacts = {
  signedIn: boolean;
  /** The workspace's live subscription (active / trialing / past_due), if any. */
  live: { plan_id: string; status: string } | null;
  /** requireActivePaidPlan's answer; null for a visitor. */
  gate: TopupGate | null;
  /** The buyer's plan for per-plan top-up prices (topupPlanContext). */
  plan: { slug: string | null; centsPerCredit: number | null };
  /** The reference model's per-size credit price; null when unreadable. */
  cost: { display_name: string | null; pricing: unknown } | null;
};

/**
 * EVERYTHING THE PRICING PAGE SHOWS, read once, priced by the till's own rules.
 *
 * One loader for /plany (public) and /plan (in the app), so the two can never
 * quote different numbers. What a visitor costs: the active plans and packs
 * (both public under RLS). What a customer adds: their workspace's live
 * subscription, the top-up decision and one model price — and nothing about
 * them reaches the page beyond what the cards need to say.
 */
export async function loadPricingPage(supabase: Client): Promise<PricingPageData> {
  const now = Date.now();
  const { data: { user } } = await supabase.auth.getUser();
  const workspace = user ? await getCurrentWorkspace(supabase, user.id) : null;

  const [{ data: planRows, error: planError }, { data: packRows, error: packError }, liveSub, gate, costRow, fx, cards, serviceRows] = await Promise.all([
    supabase.from("subscription_plans").select(PLAN_COLUMNS).eq("active", true).order("sort_order"),
    supabase.from("credit_packages").select(PACK_COLUMNS).eq("active", true).order("sort_order"),
    workspace
      ? supabase.from("subscriptions").select("plan_id, status, stripe_price_id")
        .eq("workspace_id", workspace.id).in("status", LIVE_STATUSES).limit(1)
      : Promise.resolve({ data: null }),
    workspace ? requireActivePaidPlan(supabase, workspace, now) : Promise.resolve(null),
    // The reference model's per-size price. A visitor's server request may
    // read it too (the server token rides on this client, 0171): the V4.04
    // "Z tym pakietem stworzysz do" box needs the Packshot price for everyone.
    // The signed-in-only "≈ N images" basis note keeps its old rule below.
    supabase.from("ai_models").select("display_name, pricing")
      .eq("model_identifier", PRICING_PAGE.costReferenceModel).eq("active", true).limit(1),
    usdPlnRate(supabase).catch(() => null),
    readPricingCards(supabase),
    // V4.04: the tool prices the box divides by — the rows the tools charge
    // with (public under RLS). Same Promise.all: no extra round trip.
    supabase.from("service_catalog").select("slug, credits_cost, enabled")
      .in("slug", [GROVSHOT_SERVICES.analysis, GROVSHOT_SERVICES.image2k, THUMBNAIL_SERVICE]),
  ]);
  // An unreadable catalogue is an outage, not an empty offer: a page of "not
  // on sale" cards would be a false statement. The route's error boundary
  // says so instead.
  if (planError || packError) throw new Error("pricing_catalogue_unavailable");
  const plan = gate?.ok ? await topupPlanContext(supabase, gate.planId) : { slug: null, centsPerCredit: null };

  const page = buildPricingPage({
    plans: (planRows ?? []) as PlanRow[],
    packs: (packRows ?? []) as PackRowFull[],
    viewer: {
      signedIn: Boolean(user),
      live: ((liveSub.data ?? [])[0] as ViewerFacts["live"]) ?? null,
      gate,
      plan,
      cost: user ? (((costRow.data ?? [])[0] as ViewerFacts["cost"]) ?? null) : null,
    },
    toolCosts: toolCostsFrom(((costRow.data ?? [])[0] as ViewerFacts["cost"]) ?? null, (serviceRows.data ?? []) as ServiceRow[]),
    now,
    payments: paymentsEnabled(),
    fx,
  });
  const live = ((liveSub.data ?? [])[0] as { plan_id: string; status: string; stripe_price_id: string | null } | undefined) ?? null;
  const planChange = workspace && live ? await readPlanChangeView(supabase, workspace.id, live, (planRows ?? []) as PlanRow[]) : null;
  return { ...page, cards, planChange };
}

/**
 * SMART SUBSCRIPTION MANAGEMENT (0181): what the cards need to offer a change
 * — only while the module is ON and the subscription is active. Anything
 * unreadable is null, and the cards keep their "you already have a plan".
 */
async function readPlanChangeView(
  supabase: Client, workspaceId: string, live: { plan_id: string; status: string; stripe_price_id: string | null }, plans: PlanRow[],
): Promise<PlanChangeView | null> {
  try {
    if (live.status !== "active" || !(await planChangesEnabled(supabase))) return null;
    const plan = plans.find((p) => p.id === live.plan_id);
    const period = plan && live.stripe_price_id
      ? (plan.stripe_price_id_annual === live.stripe_price_id ? "annual" : plan.stripe_price_id_monthly === live.stripe_price_id ? "monthly" : null)
      : null;
    if (!plan || !period) return null;
    const { data: pending } = await supabase.from("plan_changes")
      .select("id, status, to_plan_id, to_period, effective_at, timing")
      .eq("workspace_id", workspaceId).in("status", ["held", "awaiting_payment", "scheduled"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    return {
      currentPlanId: plan.id,
      currentPeriod: period,
      pending: pending ? {
        id: pending.id, status: pending.status, toPlanId: pending.to_plan_id,
        toPeriod: pending.to_period === "annual" ? "annual" : "monthly", effectiveAt: pending.effective_at, timing: pending.timing,
      } : null,
      publishableKey: stripePublishableKey(),
    };
  } catch {
    return null;
  }
}

/**
 * PLANY V3 — the card feature lines an admin published (0179). Presentation
 * only: it never touches a price, a credit or a capability. Anything but a
 * valid document — no row, no function yet, a read error, a malformed doc —
 * is null, and the cards render the code default exactly as before.
 */
async function readPricingCards(supabase: Client): Promise<PricingCardsDoc | null> {
  try {
    const { data, error } = await supabase.rpc("pricing_cards_published");
    if (error || !data) return null;
    return readCardsDoc((data as { doc?: unknown }).doc);
  } catch {
    return null;
  }
}

/**
 * "31.10.2026, 23:59" — the deadline as written in the offer, which is
 * Warsaw time by contract (its offset says so). Read off the string rather
 * than formatted by an ICU build, so the server and the browser can never
 * render it differently.
 */
function warsawLabel(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}, ${m[4]}:${m[5]}` : iso;
}

/**
 * The page, from rows. Pure: no reads, no clock of its own — so a test can
 * feed it the production catalogue and compare every figure with what
 * `quoteCheckout` charges for the same order.
 */
export function buildPricingPage(input: {
  plans: PlanRow[];
  packs: PackRowFull[];
  viewer: ViewerFacts;
  now: number;
  payments: boolean;
  offer?: PricingOffer;
  fx?: FxRate | null;
  /** V4.04: the per-tool costs of the plan cards' preview box. */
  toolCosts?: ToolCosts;
}): PricingPageData {
  const { now, payments, viewer: facts } = input;
  const offer = input.offer ?? PRICING_OFFER;

  const plans: PricingPlanView[] = input.plans.map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    priceCents: p.price_cents,
    annualPriceCents: p.annual_price_cents ?? 0,
    currency: p.currency,
    monthlyCredits: p.monthly_credits,
    bonusCredits: p.bonus_credits,
    featured: p.featured,
    capabilities: parsePlanCapabilities(p.features),
    // Exactly the conditions priceOrder checks, decided here so a button is
    // never offered that the checkout would refuse.
    payable: {
      monthly: payments && p.price_cents > 0 && Boolean(p.stripe_price_id_monthly)
        && sellable(p, "monthly") && !premiereExpiredFor(p.slug, p.price_cents, now, offer),
      annual: payments && annualOnSale(offer) && p.price_cents > 0 && (p.annual_price_cents ?? 0) > 0
        && Boolean(p.stripe_price_id_annual) && sellable(p, "annual"),
    },
  }));
  const paid = plans.filter((p) => p.priceCents > 0);
  const freeRow = plans.find((p) => p.priceCents <= 0) ?? null;

  /* ── who is looking ─────────────────────────────────────────────────── */

  const viewer: PricingViewer = {
    signedIn: facts.signedIn,
    currentSlug: facts.live ? plans.find((p) => p.id === facts.live?.plan_id)?.slug ?? null : null,
    hasLiveSubscription: Boolean(facts.live),
    // A subscription that exists but is not active and paid-up right now
    // (past_due, trialing, a lapsed period) is "plan_inactive": the fix is in
    // the subscription settings, not in buying a second plan.
    topups: !facts.signedIn || !facts.gate ? "anonymous"
      : facts.gate.ok ? "allowed"
      : facts.gate.reason === "plan_check_failed" ? "check_failed"
      : facts.gate.reason === "plan_inactive" || facts.live ? "plan_inactive"
      : "no_plan",
  };

  /* ── top-ups: one slider, one progressive rate card (Cennik V2) ─────── */

  // The packs are out of the offer; the slider is the only way to top up.
  const packs: PricingPackView[] = [];
  const tiers: PricingTierView[] = [];
  const currency = (paid[0]?.currency ?? TOPUP_CURRENCY).toUpperCase();
  void input.packs;

  /* ── offer state, decided on server time ────────────────────────────── */

  const premiere = premiereState(now, offer);
  const annualReady = paid.length > 0 && paid.every((p) => p.payable.annual);
  const pricing = facts.cost?.pricing && typeof facts.cost.pricing === "object"
    ? facts.cost.pricing as Record<string, unknown> : null;
  const credit = (k: string) => (typeof pricing?.[k] === "number" && (pricing[k] as number) > 0 ? pricing[k] as number : null);

  return {
    viewer,
    paymentsEnabled: payments,
    plans: paid,
    free: freeRow ? { name: freeRow.name } : null,
    annual: {
      onSale: annualReady,
      savingPct: annualReady
        ? annualSavingPct(paid.map((p) => ({ priceCents: p.priceCents, annualPriceCents: p.annualPriceCents })))
        : 0,
    },
    premiere: premiere.status === "active"
      ? { endsAt: premiere.endsAt, endsAtMs: premiere.endsAtMs, serverNow: now, endsAtLabel: warsawLabel(premiere.endsAt) }
      : null,
    packs,
    tiers,
    currency,
    topup: { min: TOPUP_LIMITS.min, max: TOPUP_LIMITS.max, step: TOPUP_LIMITS.step, currency: TOPUP_CURRENCY, buyable: payments },
    fx: input.fx ? { rate: input.fx.rate, date: input.fx.date, stale: input.fx.stale } : null,
    imageCost: facts.cost && (credit("2K") !== null || credit("4K") !== null)
      ? { model: facts.cost.display_name ?? PRICING_PAGE.costReferenceModel, k2: credit("2K"), k4: credit("4K") }
      : null,
    toolCosts: input.toolCosts ?? null,
  };
}

/* ── V4.04: the costs behind "Z tym pakietem stworzysz do" ─────────────── */

/** Miniaturka's base price (lib/server/tool-prices.ts: tool_thumbnail). */
const THUMBNAIL_SERVICE = "tool_thumbnail";

type ServiceRow = { slug: string; credits_cost: number | string | null; enabled: boolean | null };

/**
 * The preview's costs, from the rows the tools charge with: Packshot = the
 * reference model's 2K/4K price (ai_models.pricing — what Packshot bills),
 * Miniaturka = tool_thumbnail, GrovShot = prompt_generation once per session
 * + grovshot_image_2k per shot, up to the generator's SHOTS_MAX shots. A row
 * that is missing or switched off → null: the box is left out, never guessed.
 */
export function toolCostsFrom(model: ViewerFacts["cost"], services: ServiceRow[]): ToolCosts {
  const svc = (slug: string) => {
    const row = services.find((r) => r.slug === slug);
    const n = row && row.enabled !== false ? Number(row.credits_cost) : Number.NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const pricing = model?.pricing && typeof model.pricing === "object" ? model.pricing as Record<string, unknown> : null;
  const size = (k: string) => (typeof pricing?.[k] === "number" && (pricing[k] as number) > 0 ? pricing[k] as number : null);
  const thumbnail = svc(THUMBNAIL_SERVICE);
  const grovshotAnalysis = svc(GROVSHOT_SERVICES.analysis);
  const grovshotShot = svc(GROVSHOT_SERVICES.image2k);
  const packshot2k = size("2K");
  if (thumbnail === null || grovshotAnalysis === null || grovshotShot === null || packshot2k === null) return null;
  return { packshot2k, packshot4k: size("4K"), thumbnail, grovshotAnalysis, grovshotShot, grovshotMaxShots: SHOTS_MAX };
}
