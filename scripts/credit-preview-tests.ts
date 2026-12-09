/**
 * V4.04 — PRICING CREDIT PREVIEW ("Z tym pakietem stworzysz do").
 *
 * A. The pure math (lib/plans/credit-preview.ts) against the spec's table.
 * B. Where the costs come from (lib/server/pricing-page.ts toolCostsFrom +
 *    loadPricingPage for a visitor) — the rows the tools charge with.
 * C. The cards as rendered (PL/EN/DE, phone and wide): three rows, values
 *    from the costs, the "Jak to obliczamy?" link, the fallback line.
 * D. The explainer's figures.
 *
 * Run: npm run test:creditpreview
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "@/lib/i18n/provider";
import { makeT } from "@/lib/i18n/t";
import pl from "@/lib/i18n/dictionaries/pl.json";
import en from "@/lib/i18n/dictionaries/en.json";
import de from "@/lib/i18n/dictionaries/de.json";
import { creditPreview, fits, grovshotMaxImages, grovshotSessionCost, type ToolCosts } from "@/lib/plans/credit-preview";
import { loadPricingPage, toolCostsFrom } from "@/lib/server/pricing-page";
import { SHOTS_MAX } from "@/lib/generator/studio";
import { CreditPreviewExplainer, PlanCards } from "@/components/plan/plan-cards";
import type { PricingPageData, PricingPlanView } from "@/components/plan/pricing-types";

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: string) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail ? `\n      ${detail}` : ""}`);
}
const read = (p: string) => readFileSync(p, "utf8");
type Dict = Parameters<typeof makeT>[0];
const DICTS = { pl: pl as unknown as Dict, en: en as unknown as Dict, de: de as unknown as Dict };
type Lang = keyof typeof DICTS;

/* PROD, 09.12.2026 (read-only SELECTs): subscription_plans.monthly_credits,
   service_catalog, ai_models "gemini-3-pro-image".pricing, welcome bonus. */
const POOLS: Record<string, number> = { free: 10, mini: 20, starter: 50, pro: 200, agency: 575 };
const PROD_COSTS: NonNullable<ToolCosts> = {
  packshot2k: 1, packshot4k: 2, thumbnail: 2, grovshotAnalysis: 5, grovshotShot: 2, grovshotMaxShots: SHOTS_MAX,
};
const SLUGS = ["free", "mini", "starter", "pro", "agency"] as const;

async function main() {
  console.log("\nA. THE MATH");
  {
    const spec7 = SLUGS.map((s) => grovshotMaxImages(POOLS[s], 5, 2, 7)?.images);
    check("GrovShot with the spec's 7-shot cap reproduces the spec table 2 / 7 / 17 / 72 / 210",
      spec7.join(",") === "2,7,17,72,210", spec7.join(","));
    const real = SLUGS.map((s) => grovshotMaxImages(POOLS[s], 5, 2, 10)?.images);
    check("GrovShot with the product's real cap (10) gives 2 / 7 / 20 / 80 / 230", real.join(",") === "2,7,20,80,230", real.join(","));
    check("the generator's cap is 10 shots per session (lib/generator/studio.ts SHOTS_MAX)", SHOTS_MAX === 10);
    const thumbs = SLUGS.map((s) => fits(POOLS[s], 2));
    check("Thumbnails at 2 cr.: 5 / 10 / 25 / 100 / 287 (floor)", thumbs.join(",") === "5,10,25,100,287", thumbs.join(","));
    const packs = SLUGS.map((s) => fits(POOLS[s], 1));
    check("Packshots at 2K = 1 cr.: 10 / 20 / 50 / 200 / 575", packs.join(",") === "10,20,50,200,575", packs.join(","));
    check("GrovShot session cost: 1 → 7, 5 → 15, 7 → 19, 10 → 25",
      [1, 5, 7, 10].map((n) => grovshotSessionCost(n, 5, 2)).join(",") === "7,15,19,25");
    const p575 = grovshotMaxImages(575, 5, 2, 10)!;
    check("BUSINESS: 230 images in 23 sets cost exactly 575 credits (never more than the pool)",
      p575.sessions === 23 && p575.credits === 575 && p575.credits <= 575, JSON.stringify(p575));
    for (const s of SLUGS) {
      const g = grovshotMaxImages(POOLS[s], 5, 2, 10)!;
      // Brute force: every split of the pool into k sessions, best total.
      let best = 0;
      for (let k = 1; k * 7 <= POOLS[s]; k++) best = Math.max(best, Math.min(10 * k, Math.floor((POOLS[s] - 5 * k) / 2)));
      check(`${s}: the greedy result equals the brute-force optimum (${best})`, g.images === best && g.credits <= POOLS[s]);
    }
    check("a pool smaller than one set (6 cr.) makes no GrovShot images", grovshotMaxImages(6, 5, 2, 10) === null);
    check("hundredths are exact: 2.75-credit images, 11 credits → 4; 10.99 / 2.75 → 3", fits(11, 2.75) === 4 && fits(10.99, 2.75) === 3);
    check("no cost → no figure (never a guess)", fits(100, 0) === null && fits(100, Number.NaN) === null && creditPreview(100, null) === null);
    const pv = creditPreview(200, PROD_COSTS);
    check("PRO preview: 200 / 100 / 80", pv?.packshots === 200 && pv?.thumbnails === 100 && pv?.grovshot?.images === 80, JSON.stringify(pv));
  }

  console.log("\nB. WHERE THE COSTS COME FROM");
  {
    const model = { display_name: "Nano Banana Pro", pricing: { "1K": 1, "2K": 1, "4K": 2 } };
    const services = [
      { slug: "prompt_generation", credits_cost: "5.00", enabled: true },
      { slug: "grovshot_image_2k", credits_cost: "2.00", enabled: true },
      { slug: "tool_thumbnail", credits_cost: "2.00", enabled: true },
    ];
    const c = toolCostsFrom(model, services);
    check("PROD rows → packshot 1/2, thumbnail 2, analysis 5, shot 2, cap 10", JSON.stringify(c) === JSON.stringify(PROD_COSTS), JSON.stringify(c));
    check("a disabled tool → no preview at all", toolCostsFrom(model, services.map((r) => (r.slug === "tool_thumbnail" ? { ...r, enabled: false } : r))) === null);
    check("a missing GrovShot row → no preview", toolCostsFrom(model, services.filter((r) => r.slug !== "grovshot_image_2k")) === null);
    check("no model price → no preview", toolCostsFrom(null, services) === null);
    check("no 4K price → the 4K line is simply absent", toolCostsFrom({ display_name: "X", pricing: { "2K": 1 } }, services)?.packshot4k === null);
    check("a changed price follows automatically (shot 3 cr.)",
      creditPreview(50, toolCostsFrom(model, services.map((r) => (r.slug === "grovshot_image_2k" ? { ...r, credits_cost: "3.00" } : r))))?.grovshot?.images === 13);

    // A visitor (no session): the server reads the same rows (0171 server token).
    const tables: Record<string, Record<string, unknown>[]> = {
      subscription_plans: [{ id: "p", slug: "pro", name: "Pro", price_cents: 4990, annual_price_cents: 49900, currency: "USD", monthly_credits: 200, bonus_credits: 0, capabilities: {}, active: true, sort_order: 2, stripe_sync_status: "synced", stripe_price_id: "price_x", stripe_annual_price_id: "price_y", description: null, featured: true }],
      ai_models: [{ model_id: "gemini-3-pro-image", display_name: "Nano Banana Pro", pricing: { "1K": 1, "2K": 1, "4K": 2 } }],
      service_catalog: services,
    };
    const asked: string[] = [];
    const build = (name: string) => {
      const rows = tables[name] ?? [];
      const q = {
        select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => Promise.resolve({ data: rows, error: null }),
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        single: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(res),
      };
      return q;
    };
    const db = {
      from: (name: string) => { asked.push(name); return build(name); },
      rpc: async () => ({ data: null, error: null }),
      auth: { getUser: async () => ({ data: { user: null } }) },
    } as never;
    const page = await loadPricingPage(db);
    check("visitor: /plany gets the tool costs (one more read inside the same Promise.all)",
      JSON.stringify(page.toolCosts) === JSON.stringify(PROD_COSTS), JSON.stringify(page.toolCosts));
    check("visitor: still no per-viewer image cost (signed-in footnote unchanged)", page.imageCost === null);
    check("the service_catalog read is part of the loader's single Promise.all",
      /Promise\.all\(\[[\s\S]*supabase\.from\("service_catalog"\)[\s\S]*?\]\);/.test(read("lib/server/pricing-page.ts")) && asked.includes("service_catalog"));
  }

  console.log("\nC. THE CARDS");
  {
    const PLAN = (slug: string, credits: number): PricingPlanView => ({
      id: `id-${slug}`, slug, name: slug, priceCents: 1000, annualPriceCents: 10000, currency: "USD",
      monthlyCredits: credits, bonusCredits: 0, capabilities: { workspace_members: 1 }, payable: { monthly: true, annual: true },
      description: null, featured: slug === "pro",
    });
    const plans = ["mini", "starter", "pro", "agency"].map((s) => PLAN(s, POOLS[s]));
    const data = (toolCosts: ToolCosts): PricingPageData => ({
      // A subscriber (every CTA is the disabled "you have a plan" state, so no
      // sign-in dialog provider is needed); the preview does not depend on it.
      viewer: { signedIn: true, currentSlug: "mini", hasLiveSubscription: true, topups: "allowed" },
      paymentsEnabled: true, plans, free: { name: "Free" }, annual: { onSale: true, savingPct: 16.67 }, premiere: null,
      packs: [], tiers: [], currency: "USD", topup: { min: 10, max: 1000, step: 1, currency: "USD", buyable: true },
      fx: { rate: 3.7, date: "2026-12-09", stale: false }, imageCost: null, toolCosts, cards: null,
    });
    const render = (lang: Lang, layout: "wide" | "phone", costs: ToolCosts, period: "monthly" | "annual" = "monthly") =>
      renderToStaticMarkup(createElement(I18nProvider, { locale: lang, dict: DICTS[lang] as never,
        children: createElement(PlanCards, { plans, period, data: data(costs), order: ["mini", "starter", "pro", "agency"], layout, onChangeHint: () => {} }) }));
    const card = (html: string, slug: string) => html.split(`data-plan-card="${slug}"`)[1]?.split("data-plan-card=")[0] ?? "";
    const values = (html: string) => [...html.matchAll(/data-preview-row="(\w+)"[\s\S]*?data-preview-value="[^"]*"[^>]*>([^<]+)</g)].map((m) => `${m[1]}=${m[2]}`).join(" ");
    const expected: Record<string, string> = {
      mini: "packshots=20 thumbnails=10 grovshot=7",
      starter: "packshots=50 thumbnails=25 grovshot=20",
      pro: "packshots=200 thumbnails=100 grovshot=80",
      agency: "packshots=575 thumbnails=287 grovshot=230",
    };
    for (const layout of ["wide", "phone"] as const) {
      const html = render("pl", layout, PROD_COSTS);
      for (const slug of Object.keys(expected)) {
        check(`${layout} ${slug}: ${expected[slug]}`, values(card(html, slug)) === expected[slug], values(card(html, slug)));
      }
    }
    const annual = render("pl", "wide", PROD_COSTS, "annual");
    check("annual toggle: the same monthly grant → the same figures (12 monthly tranches)",
      Object.keys(expected).every((s) => values(card(annual, s)) === expected[s]));
    const plHtml = render("pl", "wide", PROD_COSTS);
    const pro = card(plHtml, "pro");
    check("PL: header, three labels, the link — in the credits box, under the credit count",
      /data-plan-credits[\s\S]*?200[\s\S]*?data-credit-preview[\s\S]*?Z tym pakietem stworzysz do[\s\S]*?Packshotów[\s\S]*?Miniaturek[\s\S]*?Zdjęć GrovShot[\s\S]*?Jak to obliczamy\?/.test(pro));
    check("the old 2K/4K approximation lines are gone", !/data-approx/.test(plHtml));
    for (const lang of ["en", "de"] as const) {
      const t = makeT(DICTS[lang]);
      const h = card(render(lang, "phone", PROD_COSTS), "starter");
      check(`${lang.toUpperCase()}: translated header/labels/link`,
        [t("pricing.preview.title"), t("pricing.preview.packshots"), t("pricing.preview.thumbnails"), t("pricing.preview.how")].every((s) => h.includes(s.replace("?", "")))
        && !/Z tym pakietem/.test(h));
    }
    const none = render("pl", "wide", null);
    check("no costs → no preview, the honest 'cost shown before each generation' line instead",
      !/data-credit-preview/.test(none) && (none.match(/Koszt każdej generacji/g) ?? []).length === 4);
    check("the 'how' link is a button (opens the existing Modal), not a new page", /<button type="button" data-preview-how/.test(pro) && !/href="[^"]*oblicz/.test(pro));
    check("one preview per card, PRO highlight and CTA untouched",
      (plHtml.match(/data-credit-preview/g) ?? []).length === 4 && /data-tone="pro"/.test(plHtml));
  }

  console.log("\nD. THE EXPLAINER");
  {
    for (const lang of ["pl", "en", "de"] as const) {
      const html = renderToStaticMarkup(createElement(I18nProvider, { locale: lang, dict: DICTS[lang] as never,
        children: createElement(CreditPreviewExplainer, { costs: PROD_COSTS }) }));
      const t = makeT(DICTS[lang]);
      const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      check(`${lang.toUpperCase()}: 2K/4K, thumbnail, GrovShot 1/5/10, one product per set, the spec sentence`,
        /2K — 1 (kr|cr|Cr)\./.test(text) && /4K — 2 (kr|cr|Cr)\./.test(text)
        && /data-explain="grovshot-1"[^>]*>1 [^<]*— 7 /.test(html) && /data-explain="grovshot-5"[^>]*>5 [^<]*— 15 /.test(html)
        && /data-explain="grovshot-10"[^>]*>10 [^<]*— 25 /.test(html)
        && text.includes(t("pricing.preview.explain")) && /\b10\b/.test(t("pricing.preview.grovshotNote", { a: 5, s: 2, max: 10 })), text.slice(0, 400));
    }
    const plText = renderToStaticMarkup(createElement(I18nProvider, { locale: "pl", dict: DICTS.pl as never,
      children: createElement(CreditPreviewExplainer, { costs: PROD_COSTS }) }));
    check("PL: '1 zdjęcie — 7 kr.', '5 zdjęć — 15 kr.', '10 zdjęć — 25 kr.', thumbnail '2 kr. + opcjonalnie 1 kr.'",
      plText.includes("1 zdjęcie — 7 kr.") && plText.includes("5 zdjęć — 15 kr.") && plText.includes("10 zdjęć — 25 kr.")
      && plText.includes("2 kr. + opcjonalnie 1 kr. za każdy retuszowany element."));
    check("PL: the spec sentence verbatim",
      plText.includes("Podane liczby przedstawiają maksymalne wykorzystanie całej puli kredytów na wybrane narzędzie. Rzeczywisty koszt zależy od ustawień generacji."));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
void main();
