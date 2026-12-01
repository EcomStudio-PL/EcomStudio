import "server-only";
import type { Client } from "@/lib/services/workspace";
import { usdPlnRate } from "@/lib/server/fx";
import { TOPUP_BANDS } from "@/lib/plans/topup-price";

/**
 * WHAT ONE CREDIT REALLY BRINGS IN (Pricing V3, 01.12.2026) — for the admin's
 * profitability views only, never a customer price.
 *
 * Replaces the old fixed reference (19 zł per 100 credits): every offer on
 * sale today, from the ONE catalogue (subscription_plans + the top-up rate
 * card), monthly AND annual (annual = annual price ÷ 12 ÷ monthly credits),
 * bonus credits included, gross → net of VAT (billing.vat_percent, default
 * 23) → net of the card fee when billing.payment_fee_percent is set →
 * PLN at the NBP rate (else billing.usd_to_pln). The lowest net figure is the
 * floor a credit can be sold at; nothing here is averaged into one arbitrary
 * value. Historical settlements keep their own stored amounts.
 */

export type CreditOffer = { source: string; period: "month" | "year" | "topup"; grossUsd: number; netUsd: number; netPln: number };
export type CreditRevenue = { offers: CreditOffer[]; lowest: CreditOffer | null; usdToPln: number; vatPercent: number; feePercent: number };

const pos = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : d);

export async function creditRevenue(supabase: Client): Promise<CreditRevenue> {
  const [{ data: plans }, { data: billingRow }, fx] = await Promise.all([
    supabase.from("subscription_plans").select("name, price_cents, annual_price_cents, monthly_credits, bonus_credits, currency").eq("active", true),
    supabase.from("app_settings").select("value").eq("key", "billing").maybeSingle(),
    usdPlnRate(supabase).catch(() => null),
  ]);
  const b = (billingRow?.value ?? {}) as Record<string, unknown>;
  const vatPercent = pos(b.vat_percent, 23);
  const feePercent = pos(b.payment_fee_percent, 0);
  const usdToPln = fx?.rate ?? pos(b.usd_to_pln, 4);
  const offer = (source: string, period: CreditOffer["period"], grossUsd: number): CreditOffer => {
    const netUsd = (grossUsd / (1 + vatPercent / 100)) * (1 - feePercent / 100);
    return { source, period, grossUsd, netUsd, netPln: netUsd * usdToPln };
  };
  const offers: CreditOffer[] = [];
  for (const p of plans ?? []) {
    if ((p.currency ?? "USD").toUpperCase() !== "USD") continue;
    const credits = (p.monthly_credits ?? 0) + (p.bonus_credits ?? 0);
    if (credits <= 0) continue;
    if (p.price_cents > 0) offers.push(offer(p.name, "month", p.price_cents / 100 / credits));
    if ((p.annual_price_cents ?? 0) > 0) offers.push(offer(p.name, "year", (p.annual_price_cents as number) / 100 / 12 / credits));
  }
  const cheapestBand = TOPUP_BANDS[TOPUP_BANDS.length - 1];
  offers.push(offer("top-up", "topup", cheapestBand.cents / 100));
  const lowest = offers.reduce<CreditOffer | null>((a, o) => (!a || o.netUsd < a.netUsd ? o : a), null);
  return { offers, lowest, usdToPln, vatPercent, feePercent };
}
