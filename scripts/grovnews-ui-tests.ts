/**
 * GROVNEWS — CLIENT PAGE + ADMIN PULPIT.
 *
 *   npm run test:grovnewsui
 *
 * The real pages (/grovnews, /grovnews/[slug]) and the real reader render
 * against a FAKE Supabase client (rpc + from recorder): no database, no
 * Stripe, no network. The request scope (client, dictionary, admin check) is
 * swapped by scripts/stubs/grovnews-ui-env.ts in this test's esbuild command.
 *
 * S1  no access → "Kup dostęp" to the existing /checkout?kind=grovnews, and no
 *     post / edition query at all (nothing premium in the HTML)
 * S2  PAID → "Zarządzaj subskrypcją" → /settings?tab=subscriptions#grovnews
 * S3  LAUNCH_BONUS → the bonus end date (or "no time limit")
 * S4  ADMIN without entitlement → no checkout wall, the feed
 * S5  the price shown = the offer config through formatMoney
 * S6  the page never starts a subscription itself (only the existing checkout)
 * plus: category filter validation, empty state, topic anchors, the Pulpit's
 * health summary / verdict / unknown-cost rules, and the active-subscriber fix.
 */
import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import GrovNewsPage from "@/app/(app)/grovnews/page";
import GrovNewsArticlePage from "@/app/(app)/grovnews/[slug]/page";
import { ContentBlocks, GrovNewsFeed, topicAnchor } from "@/components/grovnews/reader";
import { parseContent } from "@/lib/grovnews";
import { formatMoney, formatWarsawDate, parseGrovNewsState } from "@/lib/grovnews-billing";
import {
  adminStats, adminToday, grovnewsAccessView, pickCategory, sourceErrorBucket, summarizeSourceHealth,
  type CategoryRow, type FeedPost,
} from "@/lib/services/grovnews";
import { dashboardVerdict, type DashboardSettings } from "@/components/admin/grovnews/dashboard-data";
import { aiCostLabel, formatUsdMicros, GrovNewsEconomicsPanel } from "@/components/admin/grovnews/dashboard";
import type { GrovNewsEconomics } from "@/lib/services/api-economics";
import type { Client } from "@/lib/services/workspace";
import { makeT } from "@/lib/i18n/t";
import pl from "@/lib/i18n/dictionaries/pl.json";
import en from "@/lib/i18n/dictionaries/en.json";
import de from "@/lib/i18n/dictionaries/de.json";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : `\n       ${detail}`}`);
}
const section = (s: string) => console.log(`\n${s}`);
const read = (p: string) => fs.readFileSync(p, "utf8");
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const t = makeT(pl);

/* ── a fake Supabase client that records every query ───────────────────────── */

type Op = [string, ...unknown[]];
type Query = { table: string; ops: Op[] };
type Result = { data: unknown; count?: number | null; error?: unknown };
type Table = unknown[] | ((q: Query) => Result);

function fakeDb(rpc: Record<string, unknown>, tables: Record<string, Table> = {}) {
  const log = { rpc: [] as string[], from: [] as Query[] };
  const run = (q: Query): Result => {
    const src = tables[q.table];
    if (typeof src === "function") return src(q);
    let rows = [...(src ?? [])];
    const head = q.ops.some(([op, , opts]) => op === "select" && (opts as { head?: boolean } | undefined)?.head === true);
    const count = rows.length;
    const range = q.ops.find(([op]) => op === "range");
    if (range) rows = rows.slice(Number(range[1]), Number(range[2]) + 1);
    if (q.ops.some(([op]) => op === "maybeSingle")) return { data: rows[0] ?? null, count, error: null };
    return { data: head ? null : rows, count, error: null };
  };
  const builder = (q: Query): unknown => {
    const proxy: unknown = new Proxy({}, {
      get(_, prop) {
        if (prop === "then") {
          return (ok: (v: Result) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(() => run(q)).then(ok, bad);
        }
        return (...args: unknown[]) => { q.ops.push([String(prop), ...args]); return proxy; };
      },
    });
    return proxy;
  };
  const client = {
    rpc: async (name: string) => { log.rpc.push(name); return { data: rpc[name] ?? null, error: null }; },
    from: (table: string) => { const q: Query = { table, ops: [] }; log.from.push(q); return builder(q); },
  };
  return { client, log };
}

const env = (client: unknown, admin: boolean) => {
  (globalThis as unknown as { __grovnewsUi: { client: unknown; admin: boolean } }).__grovnewsUi = { client, admin };
};

const SECRET = "TAJNY-NAGLOWEK-PREMIUM";
const CATS: CategoryRow[] = [
  { id: "c-ai", slug: "ai", name: "Sztuczna inteligencja", sort_order: 1, is_active: true },
  { id: "c-law", slug: "prawo", name: "Prawo testowe", sort_order: 2, is_active: true },
  { id: "c-old", slug: "stara", name: "Stara kategoria", sort_order: 3, is_active: false },
];
const post = (slug: string, sources = 2) => ({
  id: `p-${slug}`, slug, title: `${SECRET} ${slug}`, excerpt: "Lead wpisu.", cover_url: null,
  published_at: "2026-09-26T05:00:00Z", estimated_read_minutes: 4, category: { slug: "ai", name: "Sztuczna inteligencja" },
  sources: Array.from({ length: sources }, (_, i) => ({ url: `https://example.com/${i}`, title: `Źródło ${i}` })),
  content: "## 1. Temat\n\nTreść.", tags: [],
});
const OFFER = { available: true, price_cents: 2900, currency: "PLN" };
const noAccessState = { access: false, sources: [], offer: OFFER, paid: null, launch: null };
const tablesWith = (posts: unknown[]) => ({ grovnews_posts: posts, grovnews_categories: CATS });
const noParams = { searchParams: Promise.resolve({}) };
const postQueries = (log: { from: Query[] }) => log.from.filter((q) => q.table === "grovnews_posts");

async function main() {
  /* ── R ────────────────────────────────────────────────────────────────── */
  // 03.12.2026 (pre-launch): GrovNews Premium is retired — GrovNews is the free
  // public blog. The paywalled member feed (S1–S6, C, E1–E2 of this file) no
  // longer exists, so its render checks were replaced by the redirect checks
  // below; the reader's content rendering (E3–E7) and the Pulpit stay.
  section("R. RETIRED PREMIUM FEED — /grovnews answers 308 at /blog");
  {
    const digest = async (f: () => unknown) => {
      try { await f(); return ""; } catch (e) { return String((e as { digest?: string }).digest ?? (e as Error).message); }
    };
    const feed = await digest(() => GrovNewsPage());
    check("R1 /grovnews → 308 /blog", /NEXT_REDIRECT/.test(feed) && /;\/blog;308/.test(feed), feed);
    const art = await digest(() => GrovNewsArticlePage({ params: Promise.resolve({ slug: "a-b" }) }));
    check("R2 /grovnews/<slug> → 308 /blog/<slug>", /;\/blog\/a-b;308/.test(art), art);
    const cfg = read(fs.existsSync("next.config.ts") ? "next.config.ts" : "next.config.mjs");
    check("R3 next.config answers before the sign-in gate (both addresses, permanent)",
      /source: "\/grovnews", destination: "\/blog", permanent: true/.test(cfg)
      && /source: "\/grovnews\/:slug", destination: "\/blog\/:slug", permanent: true/.test(cfg));
    const src = ["app/(app)/grovnews/page.tsx", "app/(app)/grovnews/[slug]/page.tsx"].map((f) => code(read(f))).join("\n");
    check("R4 the old routes read nothing and sell nothing", !/supabase|checkout|stripe|listFeed|getPublishedArticle/i.test(src));
    check("R5 settings no longer show a GrovNews card", !/GrovNewsBillingCard|grovnews_my_state/.test(code(read("app/(app)/settings/page.tsx"))));
  }

  /* ── E ────────────────────────────────────────────────────────────────── */
  section("E. ARTICLE CONTENT RENDERING (shared by the blog)");
  {
    const blocks = parseContent("Wstęp.\n\n## 1. Allegro zmienia prowizje\n\nTekst.\n\n> **Oryginał:** \"Fees change.\"\n\n> **Tłumaczenie PL:** Opłaty się zmieniają.\n\n## 2. Drugi temat\n\n## Bez numeru\n\n### W skrócie\n\n- a");
    const body = renderToStaticMarkup(createElement(ContentBlocks, { blocks }));
    check("E3 '## N. title' headings get stable ids t1, t2 (the mail's #tN links)", body.includes('id="t1"') && body.includes('id="t2"')
      && (body.match(/ id="t\d+"/g) ?? []).length === 2);
    check("E4 quote blocks (Oryginał / Tłumaczenie PL) render as styled quotes", (body.match(/data-grovnews-quote/g) ?? []).length === 2
      && body.includes("<strong") && body.includes("Tłumaczenie PL:"));
    check("E5 topicAnchor: 10 → t10, no number → none, a duplicate number keeps the first id only",
      topicAnchor([{ kind: "text", text: "10. Temat" }]) === "t10" && topicAnchor([{ kind: "text", text: "Temat" }]) === null
      && (renderToStaticMarkup(createElement(ContentBlocks, { blocks: parseContent("## 1. A\n\n## 1. B") })).match(/id="t1"/g) ?? []).length === 1);
    check("E6 the daily article still writes topics as '## N. title' (lib/server/grovnews/daily.ts)",
      /`## \$\{n\}\. \$\{copy\.title\}`/.test(read("lib/server/grovnews/daily.ts")));

    const feed: FeedPost[] = [{ id: "x", slug: "x", title: "T", excerpt: "", coverUrl: null, publishedAt: null, readMinutes: 1, category: null, sourcesCount: 0 }];
    const card = renderToStaticMarkup(createElement(GrovNewsFeed, { posts: feed, locale: "pl", t }));
    check("E7 a post with no sources shows no 'Źródła: 0'", !card.includes("Źródła:"));
  }

  /* ── P ────────────────────────────────────────────────────────────────── */
  section("P. PULPIT — health summary, verdict, unknown cost, active subscribers");
  {
    const rows = [
      ...Array.from({ length: 50 }, () => ({ enabled: true, health_status: "HEALTHY", last_error: null })),
      ...Array.from({ length: 3 }, () => ({ enabled: true, health_status: "DEGRADED", last_error: "timeout" })),
      { enabled: true, health_status: "UNSUPPORTED", last_error: "http_status_403" },
      { enabled: true, health_status: "FAILED", last_error: "requires_access" },
      { enabled: false, health_status: "FAILED", last_error: "dns" },
      { enabled: true, health_status: null, last_error: null },
    ];
    const h = summarizeSourceHealth(rows);
    check("P1 '57 źródeł · 50 OK · 3 timeout · 2 auth' — real counts, causes largest first",
      h.total === 57 && h.enabled === 56 && h.disabled === 1 && h.ok === 50 && h.withErrors === 5 && h.unchecked === 1
      && h.causes.map((c) => `${c.bucket}:${c.count}`).join() === "timeout:3,auth:2", JSON.stringify(h));
    check("P2 error buckets", sourceErrorBucket("http_status_500") === "http" && sourceErrorBucket("dns") === "network"
      && sourceErrorBucket("adapter_unavailable") === "unsupported" && sourceErrorBucket("weird") === "other" && sourceErrorBucket(null) === "other");

    const S: DashboardSettings = { dailyEnabled: true, mode: "REVIEW", runHour: 6, emailEnabled: true, publishHour: null, sendHour: null };
    const at = (h: number) => new Date(Date.UTC(2026, 8, 26, h - 2, 30));
    const base = { date: "2026-09-26", items: { fetched: 0, rejected: 0, duplicates: 0 }, mail: null };
    const run = (status: string, outcome: string | null) => ({ status, stage: "DONE", trigger: "CRON", startedAt: "", finishedAt: null, outcome, error: null });
    const edition = (status: string) => ({ id: "e", status, title: "x", topics: 3, recipients: 10, failureReason: null, campaignId: null });
    check("P3 verdicts: off / waiting / missing / review / sent / failed / aiDown / noTopics", [
      dashboardVerdict(null, { ...S, dailyEnabled: false }, at(12)).key === "off",
      dashboardVerdict({ ...base, run: null, edition: null }, S, at(5)).key === "waiting",
      dashboardVerdict({ ...base, run: null, edition: null }, S, at(9)).key === "missing",
      dashboardVerdict({ ...base, run: run("DONE", "draft_review"), edition: edition("DRAFT") }, S, at(9)).key === "review",
      dashboardVerdict({ ...base, run: run("DONE", "published_queued"), edition: edition("SENT") }, S, at(9)).key === "sent",
      dashboardVerdict({ ...base, run: run("FAILED", null), edition: null }, S, at(9)).key === "failed",
      dashboardVerdict({ ...base, run: run("RUNNING", "ai_unavailable"), edition: null }, S, at(9)).key === "aiDown",
      dashboardVerdict({ ...base, run: run("DONE", "no_topics"), edition: null }, S, at(9)).key === "noTopics",
    ].every(Boolean));

    check("P4 unknown AI cost is 'Nieznany', never $0.00; partial is a floor; zero calls is a real $0.00",
      aiCostLabel({ aiCostUsdMicros: 0, aiCalls: 4, unknownCostCalls: 4 }, t).value === pl.grovnewsAdm.dash.unknown
      && aiCostLabel({ aiCostUsdMicros: 120_000, aiCalls: 5, unknownCostCalls: 1 }, t).value === "≥ $0.12"
      && aiCostLabel({ aiCostUsdMicros: 0, aiCalls: 0, unknownCostCalls: 0 }, t).value === "$0.00"
      && aiCostLabel(null, t).value === "—" && formatUsdMicros(3_400) === "$0.0034");

    const econ = (over: Partial<GrovNewsEconomics>): GrovNewsEconomics => ({
      today: { aiCostUsdMicros: 0, aiCalls: 0, unknownCostCalls: 0 }, days30: { aiCostUsdMicros: 500_000, aiCalls: 30, unknownCostCalls: 0 },
      editions30: 12, activePaid: 3, mrrCents: 8700, revenue30Cents: 8700, currency: "PLN", promoActive: 1, launchActive: 2, adminGrants: 0,
      margin30Cents: 6700, marginNote: "estimated", ...over,
    });
    const ok = renderToStaticMarkup(createElement(GrovNewsEconomicsPanel, { economics: econ({}), locale: "pl", t }));
    check("P5 economics: MRR, paid, grants, margin labelled 'Szacowana' with its note", ok.includes(formatMoney(8700, "PLN", "pl"))
      && ok.includes(formatMoney(6700, "PLN", "pl")) && ok.includes(pl.grovnewsAdm.dash.econ.estimatedMargin) && ok.includes("data-grovnews-dash-margin-note"));
    const thin = renderToStaticMarkup(createElement(GrovNewsEconomicsPanel, {
      economics: econ({ days30: { aiCostUsdMicros: 100_000, aiCalls: 9, unknownCostCalls: 2 } }), locale: "pl", t }));
    check("P6 unpriced calls → the margin is withheld and the reason said in words", !thin.includes(formatMoney(6700, "PLN", "pl"))
      && thin.includes(t("grovnewsAdm.dash.econ.insufficientUnpriced", { n: 2 })));
    const none = renderToStaticMarkup(createElement(GrovNewsEconomicsPanel, { economics: null, locale: "pl", t }));
    check("P7 no economics data → 'unavailable', no zeros", none.includes(pl.grovnewsAdm.dash.econ.unavailable) && !none.includes("0,00"));

    // The subscriber-count fix: entitlement users ∪ paid-through subscribers,
    // distinct, read page by page past 1000 rows.
    const ent = Array.from({ length: 1500 }, (_, i) => ({ user_id: `u${i}` }));
    const subs = [...Array.from({ length: 200 }, (_, i) => ({ user_id: `u${i}` })), ...Array.from({ length: 100 }, (_, i) => ({ user_id: `paid${i}` })), { user_id: null }];
    const db = fakeDb({}, { grovnews_entitlements: (q) => {
      const head = q.ops.some(([op, , o]) => op === "select" && (o as { head?: boolean } | undefined)?.head);
      if (head) return { data: null, count: 7 };
      const r = q.ops.find(([op]) => op === "range");
      return { data: ent.slice(Number(r?.[1] ?? 0), Number(r?.[2] ?? 999) + 1), count: ent.length };
    }, grovnews_subscriptions: (q) => {
      const r = q.ops.find(([op]) => op === "range");
      const paidOnly = q.ops.some(([op, col]) => op === "gt" && col === "paid_through");
      return { data: paidOnly ? subs.slice(Number(r?.[1] ?? 0), Number(r?.[2] ?? 999) + 1) : [], count: subs.length };
    }, grovnews_posts: [], profiles: [] });
    const stats = await adminStats(db.client as unknown as Client);
    check("P8 active subscribers = distinct(entitlements ∪ paid_through > now), past the 1000-row cap", stats.activeSubscribers === 1600,
      String(stats.activeSubscribers));

    const dayDb = fakeDb({}, {
      grovnews_runs: [{ status: "DONE", stage: "DONE", trigger: "CRON", started_at: "2026-09-26T04:00:00Z", finished_at: null, error: null, stats: { outcome: "published_queued" } }],
      grovnews_editions: [{ id: "e1", status: "QUEUED", title: "GrovNews", campaign_id: "k1", email_recipients: 12, failure_reason: null,
        daily: null, posts: [{ count: 1 }] }],
      grovnews_research_items: (q) => ({ data: null, count: q.ops.some(([op, col, v]) => op === "eq" && col === "status" && v === "REJECTED") ? 9
        : q.ops.some(([op, col]) => op === "eq" && col === "status") ? 4 : 40 }),
      newsletter_campaigns: [{ status: "sending" }],
      newsletter_recipients: (q) => ({ data: null, count: q.ops.some(([op, , v]) => op === "eq" && v === "sent") ? 10
        : q.ops.some(([op, , v]) => op === "eq" && v === "failed") ? 1 : 12 }),
    });
    const day = await adminToday(dayDb.client as unknown as Client, new Date("2026-09-26T08:00:00Z"));
    check("P9 today: fetched / rejected / duplicates, edition, mail recipients / sent / failed — all counted",
      day.date === "2026-09-26" && day.items.fetched === 40 && day.items.rejected === 9 && day.items.duplicates === 4
      && day.edition?.status === "QUEUED" && day.edition.topics === 1 && day.run?.outcome === "published_queued"
      && day.mail?.recipients === 12 && day.mail.sent === 10 && day.mail.failed === 1 && day.mail.campaignStatus === "sending", JSON.stringify(day));
    const since = dayDb.log.from.find((q) => q.table === "grovnews_research_items")?.ops.find(([op]) => op === "gte")?.[2];
    check("P10 'today' starts at Warsaw midnight (22:00 UTC in summer)", since === "2026-09-25T22:00:00.000Z", String(since));
  }

  /* ── I ────────────────────────────────────────────────────────────────── */
  section("I. I18N — every new key in PL, EN and DE");
  {
    const files = ["components/grovnews/reader.tsx", "components/grovnews/access-card.tsx", "components/admin/grovnews/dashboard.tsx",
      "app/(app)/grovnews/page.tsx", "app/admin/newsletter/grovnews/page.tsx"];
    const keys = new Set<string>();
    for (const f of files) for (const m of read(f).matchAll(/"((?:grovnews|grovnewsAdm)\.[A-Za-z0-9_.]+)"/g)) if (!m[1].endsWith(".")) keys.add(m[1]);
    const fam: Record<string, readonly string[]> = {
      "grovnews.hero.points": ["marketplace", "ai", "law", "trade", "digest"],
      "grovnews.empty.points": ["edition", "categories", "digest"],
      "grovnews.status.kind": ["PAID", "LAUNCH_BONUS", "PROMO", "ADMIN_GRANT", "ADMIN"],
      "grovnewsAdm.dash.bucket": ["timeout", "auth", "http", "network", "format", "empty", "unsupported", "other"],
    };
    for (const [b, m] of Object.entries(fam)) m.forEach((k) => keys.add(`${b}.${k}`));
    const get = (d: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), d);
    for (const [name, dict] of [["pl", pl], ["en", en], ["de", de]] as const) {
      const missing = [...keys].filter((k) => typeof get(dict, k) !== "string");
      check(`${name}: all ${keys.size} keys resolve`, missing.length === 0, missing.join(", "));
    }
    const client = ["components/grovnews/reader.tsx", "components/grovnews/access-card.tsx", "app/(app)/grovnews/page.tsx"].map(read).join("\n");
    check("no admin namespace in the subscriber-facing files", !client.includes("grovnewsAdm."));
  }

  console.log(failed ? `\n${failed} GrovNews UI test(s) failed.` : "\nAll GrovNews UI tests passed.");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
