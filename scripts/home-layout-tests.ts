/**
 * „EDYTUJ STRONĘ” V2 ON /home — the layout (lib/home-layout.ts), the page it
 * draws (components/seller-home), the editor's registry and bulk pairing, the
 * footer, and the server-side guards.
 *
 *   npm run test:homelayout          (this file)
 *   npm run test:homelayout:sql      (0170 against a real Postgres)
 *
 *   A  tool visibility is one rule: hidden tool → gone for a customer,
 *      marked „Narzędzie ukryte” in edit mode; no gaps, no empty slides
 *   B  sections: hide, order, no empty wrapper, marked „Ukryta” in edit mode
 *   C  lists: add / hide / move / remove / edit, slot numbers never reused,
 *      unsafe text and links refused, the default layout = the page as it was
 *   D  photo grids and product photos (`<slot>.ref`): registry, media slot
 *   E  bulk upload: „name” + „name-ref” pairing, problems never guessed,
 *      single files and the before/after pairing unchanged
 *   F  the footer: the shared SiteFooter, /home only, after „Zgłoś błąd”
 *   G  server: admin-only, re-validated, compare-and-set, history, no
 *      parallel systems
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  HOME_SECTION_IDS, LIST_LIMITS, SLOT_MAX, addEntry, cleanHref, cleanText, defaultHomeLayout, elementVisible, familySlot,
  gridSlotKey, layoutItems, layoutKey, layoutSlotKeys, moveEntry, moveSection, normalizeHomeLayout, ownText, refSlotKey,
  keepCounters, removeEntry, sectionItem, setEntryHidden, setSectionHidden, setSectionItem, updateEntry,
  CTA_SECTION, HOME_CTA_IDS, cleanCtaHref, ctaTargetItem, hrefTool, resolveCta, setCta, tileState,
  type HomeLayout, type HomeToolEntry,
} from "@/lib/home-layout";
import {
  BEFORE_AFTER, CAROUSEL, FEATURED, PROMO_BANNERS, SESSIONS, SHOWCASE, THUMBNAILS, UPLOAD_TOOLS,
} from "@/lib/seller-home-config";
import type { ItemState, ItemStatus } from "@/lib/seller-home-model";
import { CATEGORIES } from "@/lib/categories";
import { CATALOG_ITEMS } from "@/lib/tool-cards";
import type { SellerHomeData } from "@/lib/server/seller-home";
import { referencedItems } from "@/lib/server/seller-home";
import { SellerHomeView } from "@/components/seller-home/seller-home";
import { ToolCarousel } from "@/components/seller-home/tool-carousel";
import { gridTiles, pairCards, toolTiles } from "@/components/seller-home/home-view";
import { MediaSlot } from "@/components/seller-home/media-slot";
import { Showcase } from "@/components/seller-home/sections";
import { SQUARE_BREAKPOINTS, fadeMask, masonryCut, squareRows } from "@/components/seller-home/grid-window";
import { homePage, icePageFor, slotSpec } from "@/lib/ice/registry";
import { groupPairs, groupRefs, refSuffix } from "@/lib/ice/pairs";
import { planBulk } from "@/components/ice/editor/bulk-panel";
import { slotReadBatches, SLOT_READ_CAP } from "@/lib/server/seller-home-slots";
import type { ResolvedSlot } from "@/lib/server/media-slots";

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: string) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail ? `\n      ${detail}` : ""}`);
}
const section = (title: string) => console.log(`\n${title}`);
const read = (p: string) => readFileSync(p, "utf8");
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const T = (k: string, v?: Record<string, string | number>) => (v ? `${k}(${Object.values(v).join(",")})` : k);
const S = (key: string, status: ItemStatus = "live", extra: Partial<ItemState> = {}): ItemState => ({ key, href: `/t/${key}`, status, credits: 4, ...extra });

const ALL_KEYS = referencedItems(defaultHomeLayout());
const allLive = (omit: readonly string[] = [], hiddenForCustomers: readonly string[] = []) =>
  Object.fromEntries(ALL_KEYS.filter((k) => !omit.includes(k)).map((k) => [k, S(k, "live", hiddenForCustomers.includes(k) ? { customerHidden: true } : {})]));
const D = (over: Partial<SellerHomeData> = {}): SellerHomeData => ({
  balance: 10, items: allLive(), uploadTools: [], toolSlots: {}, channel: null, askChannel: false, interests: [], soon: [],
  pro: null, banners: [], slots: new Map(), isAdmin: false, layout: defaultHomeLayout(), editing: false, ...over,
});
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

/* ── A ─────────────────────────────────────────────────────────────────── */

section("A. TOOL VISIBILITY — ONE RULE, ON THE SERVER, FOR EVERY ELEMENT");
{
  // A customer: the loader leaves a tool they are not offered out of `items`.
  const hiddenTool = CAROUSEL[2].item;
  const customer = D({ items: allLive([hiddenTool]) });
  const tiles = toolTiles("carousel", customer, T, "pl", { width: 1, height: 1 });
  check("A1 a tool hidden by the admin is not on the customer's carousel — and takes no place (no empty slide)",
    tiles.length === CAROUSEL.length - 1 && !tiles.some((x) => x.item === hiddenTool));
  const page = html(createElement(ToolCarousel, { data: customer, t: T, locale: "pl" }));
  check("A2 …nor in the rendered page (no tile, no clone)", !page.includes(`data-carousel-tile="${hiddenTool}"`) && !page.includes(`data-carousel-clone="${hiddenTool}"`));
  // The same tool in every list it can be bound to.
  const ba = BEFORE_AFTER[0].item;
  const feat = FEATURED[0].item;
  const gone = D({ items: allLive([ba, feat]) });
  check("A3 …nor in before/after or the Moda tools",
    !pairCards(gone, T, "pl").some((p) => p.item === ba) && !toolTiles("featured", gone, T, "pl", { width: 1, height: 1 }).some((x) => x.item === feat));
  // A section bound to a hidden tool disappears whole.
  const promoTool = sectionItem(defaultHomeLayout(), "promo1")!;
  const noPromo = html(createElement(SellerHomeView, { data: D({ items: allLive([promoTool]) }), t: T, locale: "pl" }));
  check("A4 a banner whose tool is hidden is not drawn at all", !noPromo.includes(`data-promo="${PROMO_BANNERS.first.key}"`));
  // The admin in „Edytuj stronę”: shown, marked, dimmed.
  const admin = D({ isAdmin: true, editing: true, items: allLive([], [hiddenTool]) });
  const marked = toolTiles("carousel", admin, T, "pl", { width: 1, height: 1 }).find((x) => x.item === hiddenTool);
  check("A5 edit mode: a tool hidden for customers is drawn marked „Narzędzie ukryte”", Boolean(marked) && marked!.flags.includes("tool"));
  const editHtml = html(createElement(ToolCarousel, { data: admin, t: T, locale: "pl" }));
  check("A6 …with the flag on the tile, never on a loop copy", count(editHtml, /data-home-flag="tool"/g) === 1);
  // „Podgląd jako klient” is viewerIsAdmin=false: isAdmin false, editing false → exactly the customer page.
  const preview = html(createElement(SellerHomeView, { data: D({ items: allLive([hiddenTool]) }), t: T, locale: "pl" }));
  check("A7 the customer preview has no edit marks, no section handles and no hidden tool",
    !/data-home-flag|data-home-section/.test(preview) && !preview.includes(`data-carousel-tile="${hiddenTool}"`));
  check("A8 the visibility rule: section, item, tool — all three",
    elementVisible({ sectionHidden: false, hidden: false, tool: "x", toolShown: () => true })
    && !elementVisible({ sectionHidden: true, hidden: false, tool: "x", toolShown: () => true })
    && !elementVisible({ sectionHidden: false, hidden: true, tool: "x", toolShown: () => true })
    && !elementVisible({ sectionHidden: false, hidden: false, tool: "x", toolShown: () => false })
    && elementVisible({ sectionHidden: false, hidden: false, tool: null, toolShown: () => false }));
  // Server-side: a direct URL is the route guard's (FeatureGate), which this task does not touch.
  check("A9 a hidden tool's direct URL stays guarded on the server: FeatureGate still answers notFound() to a customer",
    /notFound\(\)/.test(read("components/feature-gate.tsx")) && /viewerIsAdmin|isAdminUser/.test(read("components/feature-gate.tsx")));
  // Every tool a layout binds is read by the loader (its state decides).
  const unused = CATALOG_ITEMS.map((c) => c.key).find((k) => !ALL_KEYS.includes(k))!;
  const extra: HomeLayout = { ...defaultHomeLayout(), carousel: [...defaultHomeLayout().carousel, { id: "cnew", item: unused }] };
  check("A10 a tool the admin binds to a new tile is read by the loader like the config's (its state decides)",
    Boolean(unused) && !referencedItems(defaultHomeLayout()).includes(unused) && referencedItems(extra).includes(unused) && layoutItems(extra).includes(unused));
  // The loop only with ≥5 tiles; fewer is the plain rail.
  const few = D({ items: Object.fromEntries(CAROUSEL.slice(0, 4).map((c) => [c.item, S(c.item)])) });
  const fewHtml = html(createElement(ToolCarousel, { data: few, t: T, locale: "pl" }));
  check("A11 under five visible tiles: no loop, no copies; five or more: the loop", !fewHtml.includes("data-carousel-clone")
    && html(createElement(ToolCarousel, { data: D(), t: T, locale: "pl" })).includes("data-carousel-clone"));
  const hiddenMany = D({ layout: CAROUSEL.slice(0, CAROUSEL.length - 4).reduce((l, c) => setEntryHidden(l, "carousel", l.carousel.find((e) => e.item === c.item)!.id, true), defaultHomeLayout()) });
  check("A12 …counted after hiding (admin-hidden tiles do not count)", !html(createElement(ToolCarousel, { data: hiddenMany, t: T, locale: "pl" })).includes("data-carousel-clone"));
}

/* ── B ─────────────────────────────────────────────────────────────────── */

section("B. SECTIONS — VISIBILITY, ORDER, NO GAPS");
{
  const base = html(createElement(SellerHomeView, { data: D(), t: T, locale: "pl" }));
  const hidden = setSectionHidden(defaultHomeLayout(), "thumbnails", true);
  const page = html(createElement(SellerHomeView, { data: D({ layout: hidden }), t: T, locale: "pl" }));
  check("B1 a hidden section is not in the customer's page", base.includes("data-seller-thumbnails") && !page.includes("data-seller-thumbnails"));
  check("B2 …and leaves no wrapper behind (the customer DOM has no section wrappers at all)", !/data-home-section/.test(page) && !/data-home-section/.test(base));
  const edit = html(createElement(SellerHomeView, { data: D({ layout: hidden, isAdmin: true, editing: true }), t: T, locale: "pl" }));
  check("B3 edit mode: the hidden section stays in place, greyed and marked „Ukryta”",
    /data-home-section="thumbnails" data-home-hidden="true"/.test(edit) && /data-home-flag="section"/.test(edit) && /opacity-45 grayscale/.test(edit) && edit.includes("data-seller-thumbnails"));
  const moved = moveSection(defaultHomeLayout(), "featured", 0);
  const movedHtml = html(createElement(SellerHomeView, { data: D({ layout: moved }), t: T, locale: "pl" }));
  check("B4 a moved section is drawn in its new place", movedHtml.indexOf("data-featured=") < movedHtml.indexOf("data-carousel-tile="));
  check("B5 the default order is the page's order (12 sections, none hidden)", defaultHomeLayout().sections.map((s) => s.id).join() === HOME_SECTION_IDS.join()
    && defaultHomeLayout().sections.every((s) => !s.hidden));
  const n = normalizeHomeLayout({ v: 1, sections: [{ id: "soon" }, { id: "evil" }, { id: "carousel" }, { id: "soon" }] });
  check("B6 the stored order keeps its stable ids; an unknown or repeated section is dropped and a missing one comes back after its default predecessor",
    n.sections.length === 12 && new Set(n.sections.map((s) => s.id)).size === 12 && n.sections[0].id === "soon" && n.sections[1].id === "carousel"
    && n.sections[2].id === "upload" && !n.sections.some((s) => (s.id as string) === "evil"));
  check("B7 a section's button tool can be changed (catalogue items only) and back to the default",
    sectionItem(setSectionItem(defaultHomeLayout(), "promo1", "retouch"), "promo1") === "retouch"
    && sectionItem(setSectionItem(setSectionItem(defaultHomeLayout(), "promo1", "retouch"), "promo1", null), "promo1") === "generator"
    && sectionItem(setSectionItem(defaultHomeLayout(), "promo1", "not-a-tool"), "promo1") === "generator");
  // Empty placeholders are not hidden by anything here.
  check("B8 empty slots keep their placeholders: with nothing filled every grid tile is still drawn (as the empty slot)",
    count(base, /data-square-tile/g) === THUMBNAILS.tiles.length && count(base, /data-media-slot="empty"/g) > 0);
  const withSoon = html(createElement(SellerHomeView, { data: D({ soon: ["video"] as SellerHomeData["soon"] }), t: T, locale: "pl" }));
  check("B9 a section with nothing to show draws nothing (no campaign, nothing coming) — no wrapper, no gap",
    !base.includes("data-banner") && !base.includes("data-seller-soon") && withSoon.includes("data-seller-soon"));
}

/* ── C ─────────────────────────────────────────────────────────────────── */

section("C. LISTS — ADD, HIDE, MOVE, REMOVE, EDIT; SAFE TEXT AND LINKS");
{
  const d = defaultHomeLayout();
  check("C1 the default layout IS the config: carousel, featured, before/after, pills, grids — same items, same order, same slots",
    d.carousel.map((e) => e.item).join() === CAROUSEL.map((c) => c.item).join()
    && d.featured.map((e) => e.item).join() === FEATURED.map((f) => f.item).join()
    && d.beforeAfter.map((e) => e.item).join() === BEFORE_AFTER.map((b) => b.item).join()
    && d.pills.map((p) => p.id).join() === UPLOAD_TOOLS.map((u) => u.key).join()
    && d.thumbnails.map((e) => gridSlotKey("thumbnails", e.n)).join() === THUMBNAILS.tiles.map((x) => x.media.configKey).join()
    && d.sessions.map((e) => gridSlotKey("sessions", e.n)).join() === SESSIONS.tiles.map((x) => x.media.configKey).join()
    && d.showcase.map((e) => gridSlotKey("showcase", e.n)).join() === SHOWCASE.gallery.map((m) => m.configKey).join());
  check("C2 normalize(default) = default; garbage = default", layoutKey(normalizeHomeLayout(JSON.parse(JSON.stringify(d)))) === layoutKey(d)
    && layoutKey(normalizeHomeLayout(null)) === layoutKey(d) && layoutKey(normalizeHomeLayout({ v: 2 })) === layoutKey(d) && layoutKey(normalizeHomeLayout("x")) === layoutKey(d));
  const added = addEntry(d, "thumbnails");
  check("C3 a new photo takes the next slot number", "layout" in added && added.layout.thumbnails.at(-1)!.n === 21 && added.layout.seq.thumbnails === 21);
  if ("layout" in added) {
    const removed = removeEntry(added.layout, "thumbnails", added.id);
    const again = addEntry(removed, "thumbnails");
    check("C4 …and a removed photo's number is never reused (its pictures come back with an undo)", "layout" in again && again.layout.thumbnails.at(-1)!.n === 22);
    check("C5 the counter never goes back through a save — not even a restore of an older version (the server keeps the higher one)",
      keepCounters(normalizeHomeLayout({ ...removed, seq: { ...removed.seq, thumbnails: 3 } }), removed).seq.thumbnails === 21
      && keepCounters(defaultHomeLayout(), removed).seq.thumbnails === 21 && /keepCounters\(normalizeHomeLayout\(input\.doc\), before\.layout\)/.test(read("lib/server/ice/home.ts")));
  }
  const first = d.carousel[0].id;
  check("C6 hide / show an item", setEntryHidden(d, "carousel", first, true).carousel[0].hidden === true && !setEntryHidden(setEntryHidden(d, "carousel", first, true), "carousel", first, false).carousel[0].hidden);
  check("C7 move an item (drag and the buttons are the same operation)", moveEntry(d, "carousel", first, 3).carousel[3].id === first && moveEntry(d, "carousel", first, 99).carousel[0].id === first);
  check("C8 remove takes the item off the list only", removeEntry(d, "carousel", first).carousel.length === d.carousel.length - 1);
  const freeCat = CATEGORIES.map((c) => `cat:${c.key}`).find((k) => !d.carousel.some((e) => e.item === k))!;
  const tool = addEntry(d, "carousel", { item: freeCat });
  check("C9 a new tool tile is bound to a real tool; the same tool twice on one list is refused", "layout" in tool && tool.layout.carousel.at(-1)!.item === freeCat
    && "error" in addEntry("layout" in tool ? tool.layout : d, "carousel", { item: freeCat })
    && normalizeHomeLayout({ v: 1, carousel: [{ id: "a", item: "retouch" }, { id: "b", item: "retouch" }] }).carousel.length === 1);
  check("C9b the default ids survive a save (camelCase config keys: c-aiBackground)", d.carousel.every((e) => normalizeHomeLayout(d).carousel.some((x) => x.id === e.id))
    && d.featured.every((e) => normalizeHomeLayout(d).featured.some((x) => x.id === e.id)));
  check("C10 limits: a full list refuses another item", "error" in addEntry({ ...d, pills: d.pills }, "pills") && LIST_LIMITS.carousel === 30);
  check("C11 a slot family is bounded (beforeAfter 60, grids 120)", SLOT_MAX.beforeAfter === 60 && SLOT_MAX.thumbnails === 120
    && "error" in addEntry({ ...d, seq: { ...d.seq, thumbnails: 120 } }, "thumbnails"));
  // Safe text and links.
  check("C12 text with markup, control or invisible characters is dropped; plain text is kept and trimmed",
    cleanText({ pl: "<script>alert(1)</script>" }, 80) === undefined && cleanText({ pl: "a​b" }, 80) === undefined
    && cleanText({ pl: "x\u0007" }, 80) === undefined && JSON.stringify(cleanText({ pl: "  Buty  zimowe ", en: "Shoes" }, 80)) === '{"pl":"Buty zimowe","en":"Shoes"}'
    && cleanText({ pl: "x".repeat(81) }, 80) === undefined);
  check("C13 links: only an in-app path — no scheme, no host, no //, no ..",
    cleanHref("/k/moda/street") === "/k/moda/street" && cleanHref("https://evil.example") === undefined && cleanHref("//evil.example") === undefined
    && cleanHref("javascript:alert(1)") === undefined && cleanHref("/a/../admin") === undefined && cleanHref("/x\"onmouseover=1") === undefined);
  const dirty = normalizeHomeLayout({
    v: 1,
    carousel: [
      { id: "c1", item: "generator", name: { pl: "<b>x</b>", en: "Good" }, href: "https://evil.example" },
      { id: "c1", item: "retouch" },
      { id: "BAD ID", item: "retouch" },
      { id: "c2", item: "no.such.tool" },
      { id: "c3", item: "generator" },
    ],
    thumbnails: [{ id: "t1", n: 5 }, { id: "t2", n: 5 }, { id: "t3", n: 999 }],
  });
  check("C14 the server's normalize drops bad ids, unknown tools, duplicate tools/ids/slots, unsafe text and outside links item by item",
    dirty.carousel.length === 1 && dirty.carousel[0].id === "c1" && JSON.stringify(dirty.carousel[0].name) === '{"en":"Good"}' && !dirty.carousel[0].href
    && dirty.thumbnails.length === 1 && dirty.thumbnails[0].n === 5);
  const own: HomeToolEntry = { ...d.carousel[0], name: { pl: "Moja nazwa" } };
  const withOwn = updateEntry(d, "carousel", own);
  const ownTiles = toolTiles("carousel", D({ layout: withOwn }), T, "pl", { width: 1, height: 1 });
  check("C15 an own name shows in its language; another language keeps the tool's translated name (no Polish on the English page)",
    ownTiles[0].name === "Moja nazwa" && toolTiles("carousel", D({ layout: withOwn }), T, "en", { width: 1, height: 1 })[0].name !== "Moja nazwa"
    && ownText({ pl: "x" }, "de") === null);
  const linked = updateEntry(d, "carousel", { ...d.carousel[0], href: "/k/moda/street" });
  check("C16 an own link applies only while the tool is live (an inert tile opens nothing)",
    toolTiles("carousel", D({ layout: linked }), T, "pl", { width: 1, height: 1 })[0].state.href === "/k/moda/street"
    && toolTiles("carousel", D({ layout: linked, items: { ...allLive(), [d.carousel[0].item]: S(d.carousel[0].item, "soon") } }), T, "pl", { width: 1, height: 1 })[0].state.href !== "/k/moda/street");
  const hiddenItem = setEntryHidden(d, "featured", d.featured[0].id, true);
  check("C17 a hidden item is gone for a customer and marked „Ukryty element” in edit mode",
    !toolTiles("featured", D({ layout: hiddenItem }), T, "pl", { width: 1, height: 1 }).some((x) => x.id === d.featured[0].id)
    && toolTiles("featured", D({ layout: hiddenItem, editing: true, isAdmin: true }), T, "pl", { width: 1, height: 1 }).find((x) => x.id === d.featured[0].id)!.flags.includes("item"));
  const delSource = read("components/ice/editor/layout-panel.tsx");
  check("C18 removing asks first, and offers an undo that puts back exactly that item", /window\.confirm\(t\("ice\.layout\.confirmRemove"\)\)/.test(delSource)
    && /label: t\("ice\.layout\.undo"\)/.test(delSource) && /arr\.splice\(Math\.min\(index, arr\.length\), 0, e\)/.test(delSource));
  check("C19 removing never touches media, tools or generations: the panel's only write is the layout document",
    !/slotSave|media_assets|generation|deleteAsset|\.delete\(/.test(delSource.slice(delSource.indexOf("const remove = async"), delSource.indexOf("const bulk = BULK_GROUP"))));
}

/* ── D ─────────────────────────────────────────────────────────────────── */

section("D. PHOTO GRIDS AND PRODUCT PHOTOS");
{
  const l = defaultHomeLayout();
  const added = addEntry(l, "sessions");
  const lay = "layout" in added ? added.layout : l;
  const page = homePage(lay);
  const ids = page.sections.flatMap((s) => s.elements.map((e) => e.id));
  const newKey = gridSlotKey("sessions", 17);
  check("D1 the editor's page is built from the layout: a new photo and its product photo are elements", ids.includes(newKey) && ids.includes(refSlotKey(newKey)));
  check("D2 a family key the registry did not list still has a spec (same frame as its photo); anything else does not",
    slotSpec(gridSlotKey("thumbnails", 99))?.ratio === slotSpec(gridSlotKey("thumbnails", 1))?.ratio
    && slotSpec(refSlotKey(gridSlotKey("thumbnails", 99)))?.ratio === slotSpec(gridSlotKey("thumbnails", 1))?.ratio
    && slotSpec("homeMedia.thumbnails.999") === undefined && slotSpec("homeMedia.evil.1") === undefined
    && familySlot("homeMedia.beforeAfter.61.before") === null);
  check("D3 the static registry is the default layout (texts, deny checks and tests read it)", layoutKey(defaultHomeLayout()) === layoutKey(normalizeHomeLayout(null))
    && JSON.stringify(icePageFor("/home")?.sections.map((s) => s.elements.map((e) => e.id))) === JSON.stringify(homePage().sections.map((s) => s.elements.map((e) => e.id))));
  const bulk = page.bulk ?? [];
  check("D4 the grids' bulk groups take product photos; carousel and samples do not", ["thumbnails", "showcase", "sessions"].every((k) => bulk.find((g) => g.key === k)?.refs === true)
    && !bulk.find((g) => g.key === "carousel")?.refs && !bulk.find((g) => g.key === "beforeAfter")?.refs);
  check("D5 every grid tile has its product-photo key, and the page reads both (batched under the resolver's bound)",
    gridTiles("thumbnails", D()).every((x) => x.refKey === `${x.media.configKey}.ref`)
    && layoutSlotKeys(l).filter((k) => k.endsWith(".ref")).length === 48
    && slotReadBatches(Array.from({ length: 190 }, (_, i) => `k${i}`), layoutSlotKeys(l)).every((b) => b.length <= SLOT_READ_CAP));
  // The media slot: product photo only on a filled image result.
  const img = (key: string, id: string): ResolvedSlot => ({
    key, mediaType: "image", alt: "", fit: "cover", position: "center center", autoplay: false, muted: true, loop: false, controls: false,
    desktop: `https://cdn.example/${id}.webp`, desktopWidth: 1200, desktopHeight: 1200,
  } as ResolvedSlot);
  const media = { configKey: gridSlotKey("thumbnails", 1), kind: "image" as const, src: null, width: 1200, height: 1200 };
  const home = (slots: Record<string, ResolvedSlot>) => ({ slots, locale: "pl" });
  const both = html(createElement(MediaSlot, { media, refKey: refSlotKey(media.configKey), home: home({ [media.configKey]: img(media.configKey, "r"), [refSlotKey(media.configKey)]: img(refSlotKey(media.configKey), "p") }), label: "x", hint: "y", sizes: "100vw" }));
  const only = html(createElement(MediaSlot, { media, refKey: refSlotKey(media.configKey), home: home({ [media.configKey]: img(media.configKey, "r") }), label: "x", hint: "y", sizes: "100vw" }));
  check("D6 a result with a product photo: both layers in the same frame (the swap), the product photo hidden from assistive tech",
    /data-ref-swap/.test(both) && /data-has-ref/.test(both) && /data-ref="true" aria-hidden="true"/.test(both) && both.includes("p.webp") && both.includes("r.webp"));
  check("D7 no product photo → exactly as before (no swap layer)", !/data-ref-swap/.test(only) && only.includes("r.webp"));
  const css = read("app/globals.css");
  const swap = read("components/seller-home/ref-swap.tsx");
  check("D8 desktop: a 250 ms crossfade on hover only where a real pointer hovers; reduced motion → instant",
    /\.ref-swap > \[data-ref\] \{ opacity: 0; transition: opacity 250ms ease; \}/.test(css) && /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.ref-swap:hover > \[data-ref\] \{ opacity: 1; \}\s*\}/.test(css)
    && /@media \(prefers-reduced-motion: reduce\) \{\s*\.ref-swap > \[data-ref\] \{ transition: none; \}\s*\}/.test(css) && /\.ref-swap\[data-on\] > \[data-ref\] \{ opacity: 1; \}/.test(css));
  check("D9 phone: a held finger (≥350 ms, still) shows it; lifting, moving (a scroll), cancel or leaving puts the result back; nothing is prevented on touch start",
    /const HOLD_MS = 350;/.test(swap) && /SLOP_PX = 8/.test(swap) && /onPointerUp=\{cancel\} onPointerCancel=\{cancel\}/.test(swap)
    && /onPointerLeave/.test(swap) && !/onTouchStart|preventDefault\(\);\s*\n\s*start\.current/.test(swap) && /if \(e\.pointerType === "mouse"\) return;/.test(swap));
  check("D10 …the click a long press ends in is swallowed (no accidental open), a short tap is untouched; no callout menu on iOS",
    /onClickCapture=\{onClickCapture\}/.test(swap) && /if \(!swallow\.current\) return;/.test(swap) && /-webkit-touch-callout: none/.test(css));
  check("D11 the product photo is never written over the result: its own slot (`.ref`), its own crop", refSlotKey("homeMedia.thumbnails.1") === "homeMedia.thumbnails.1.ref"
    && /ratio/.test(JSON.stringify(slotSpec("homeMedia.thumbnails.1.ref"))));
}

/* ── D2: the grids measured from what is shown ─────────────────────────── */

section("D2. PHOTO GRIDS — ROWS, FADE AND BUTTON FROM THE VISIBLE PHOTOS ONLY");
{
  const rows = (n: number) => SQUARE_BREAKPOINTS.map((b) => squareRows(n, b.cols, b.max)).join();
  check("D2a all 20 Miniaturki: 3 / 3 / 4 rows (the page as it was)", rows(20) === "3,3,4");
  check("D2b 10 shown: 3 / 3 / 2 rows — no empty rows on a desktop", rows(10) === "3,3,2");
  check("D2c 5 shown: 3 / 2 / 1; one shown: 1 / 1 / 1; none: 0", rows(5) === "3,2,1" && rows(1) === "1,1,1" && rows(0) === "0,0,0");
  check("D2d the fade starts on the last shown row; one row has none", fadeMask(2).startsWith("linear-gradient(to bottom,black 50%") && fadeMask(1) === "none");
  const half = D({ layout: defaultHomeLayout().thumbnails.slice(10).reduce((l, e) => setEntryHidden(l, "thumbnails", e.id, true), defaultHomeLayout()) });
  const html10 = html(createElement(SellerHomeView, { data: half, t: T, locale: "pl" }));
  const gallery = /<div[^>]*data-square-gallery[^>]*>/.exec(html10)?.[0] ?? "";
  check("D2e the page: 10 of 20 hidden → 10 tiles, the window set for 2 desktop rows, the 2-row fade there",
    (html10.match(/data-square-tile/g) ?? []).length === 10 && /--sq-r-lg:2/.test(gallery) && /--sq-mask-lg:linear-gradient\(to bottom,black 50%/.test(gallery));
  const one = D({ layout: defaultHomeLayout().thumbnails.slice(3).reduce((l, e) => setEntryHidden(l, "thumbnails", e.id, true), defaultHomeLayout()) });
  const html3 = html(createElement(SellerHomeView, { data: one, t: T, locale: "pl" }));
  check("D2f 3 shown (one desktop row): no fade on a desktop and the button under the photos, not over them",
    /--sq-mask-lg:none/.test(html3) && /lg:relative lg:inset-auto lg:mt-3/.test(html3));
  const none = D({ layout: defaultHomeLayout().thumbnails.reduce((l, e) => setEntryHidden(l, "thumbnails", e.id, true), defaultHomeLayout()) });
  const html0 = html(createElement(SellerHomeView, { data: none, t: T, locale: "pl" }));
  check("D2g none shown: no grid, no fade, no empty box — the section keeps its heading and its button",
    !/data-square-gallery/.test(html0) && /data-square-cta/.test(html0) && /data-seller-thumbnails/.test(html0));
  const sess = D({ layout: defaultHomeLayout().sessions.slice(2).reduce((l, e) => setEntryHidden(l, "sessions", e.id, true), defaultHomeLayout()) });
  const htmlS = html(createElement(SellerHomeView, { data: sess, t: T, locale: "pl" }));
  check("D2h Sesje with 2 photos: a window only as tall as they are (max-height, not a fixed box), no first-paint fade",
    /data-fade-gallery/.test(htmlS) && /max-h-\[var\(--fw-h\)\]/.test(htmlS) && !/data-cut/.test(htmlS.slice(htmlS.indexOf("data-seller-sessions")))
    && (htmlS.match(/data-home-item="sessions:/g) ?? []).length === 2 && !masonryCut(SESSIONS.tiles.slice(0, 2).map((x) => x.media), 4, [4, 2.75]),
    JSON.stringify({ fg: /data-fade-gallery/.test(htmlS), mh: /max-h-\[var\(--fw-h\)\]/.test(htmlS), n: (htmlS.match(/data-home-item="sessions:/g) ?? []).length }));
}

/* ── E ─────────────────────────────────────────────────────────────────── */

section("E. BULK UPLOAD — PHOTO + PRODUCT PHOTO PAIRS");
{
  const f = (name: string, id = name) => ({ id, name });
  check("E1 „-ref” before the extension, any case; anything else is a photo", refSuffix("buty-ref.jpg") === "buty" && refSuffix("Buty-REF.PNG") === "Buty"
    && refSuffix("buty.jpg") === null && refSuffix("ref.jpg") === null && refSuffix("buty-ref-2.jpg") === null);
  const r = groupRefs([f("buty.jpg"), f("buty-ref.jpg"), f("Kubek.png"), f("kubek-REF.webp"), f("torba.jpg")]);
  check("E2 pairs by base name regardless of case and extension; a photo without one is alone", r.units.length === 3 && r.problems.length === 0
    && r.units.find((u) => u.name === "buty.jpg")!.files.map((x) => x.name).join() === "buty.jpg,buty-ref.jpg"
    && r.units.find((u) => u.name === "Kubek.png")!.files.length === 2 && r.units.find((u) => u.name === "torba.jpg")!.files.length === 1);
  const orphan = groupRefs([f("a.jpg"), f("b-ref.jpg")]);
  check("E3 a product photo with no photo is a problem (refOrphan), never guessed", orphan.units.length === 1 && orphan.units[0].files.length === 1 && orphan.problems[0]?.reason === "refOrphan");
  const dup = groupRefs([f("a.jpg"), f("a-ref.jpg"), f("a-ref.png")]);
  check("E4 two product photos for one photo: both flagged (refDuplicate), the photo stays alone", dup.units[0].files.length === 1 && dup.problems.length === 2 && dup.problems.every((p) => p.reason === "refDuplicate"));
  const amb = groupRefs([f("a.jpg"), f("A.png"), f("a-ref.jpg")]);
  check("E5 a name that fits two photos is ambiguous (refAmbiguous)", amb.units.every((u) => u.files.length === 1) && amb.problems[0]?.reason === "refAmbiguous");
  const fixed = groupRefs([f("a.jpg", "p1"), f("A.png", "p2"), f("a-ref.jpg", "r1")], { r1: "p2" });
  check("E6 a manual link resolves it (and wins over the name)", fixed.problems.length === 0 && fixed.units.find((u) => u.id === "p2")!.files[1]?.id === "r1");
  check("E7 a folder without any -ref file is exactly what it was: one unit per file, natural order",
    groupRefs([f("10.jpg"), f("2.jpg"), f("1.jpg")]).units.map((u) => u.name).join() === "1.jpg,2.jpg,10.jpg");
  const keys = ["g.1", "g.1.ref", "g.2", "g.2.ref", "g.3", "g.3.ref"];
  const filled = new Set(["g.1", "g.2.ref"]);
  const plan = planBulk({ slots: keys, pairs: false, refs: true, mode: "empty", files: [f("x.jpg"), f("x-ref.jpg"), f("y.jpg")], order: null, filled: (k) => filled.has(k) });
  check("E8 the plan: a row per photo [photo, product photo]; „fill empty” looks at the PHOTO (a leftover product photo does not make a row taken)",
    plan.rows.length === 3 && plan.rows.every((row) => row.keys.length === 2 && row.keys[1] === `${row.keys[0]}.ref`)
    && plan.rows[0].unit === null && plan.rows[1].unit?.name === "x.jpg" && plan.rows[2].unit?.name === "y.jpg");
  check("E9 …and counts as replaced only a filled slot that actually receives a file", plan.replaced === 1);
  const replace = planBulk({ slots: keys, pairs: false, refs: true, mode: "replace", files: [f("y.jpg")], order: null, filled: (k) => filled.has(k) });
  check("E10 replacing a photo with no product photo leaves the old product photo alone", replace.replaced === 1 && replace.rows[0].unit?.files.length === 1);
  const single = planBulk({ slots: ["s.1", "s.2"], pairs: false, mode: "empty", files: [f("b.jpg"), f("a-ref.jpg")], order: null, filled: () => false });
  check("E11 groups without product photos are untouched: a „-ref” name is an ordinary file there", single.units.length === 2 && single.problems.length === 0);
  const pairs = groupPairs([f("a-przed.jpg"), f("a-po.jpg")]);
  check("E12 the before/after pairing is unchanged", pairs.pairs.length === 1 && pairs.problems.length === 0);
  const panel = read("components/ice/editor/bulk-panel.tsx");
  check("E13 the write is still ONE slotSave (all or nothing), only to the group's own keys — a product photo goes in with its photo",
    (panel.match(/transport\.slotSave\(/g) ?? []).length === 1 && /if \(!inGroup\.has\(key\) \|\| !mediaId\) return;/.test(panel)
    && /keys\.push\(k, ref\)/.test(panel));
  check("E14 the admin can fix pairing by hand: link a product photo to a photo, or remove it from a pair",
    /data-ref-link=\{p\.file\.id\}/.test(panel) && /setLinks\(\(m\) => \(\{ \.\.\.m, \[p\.file\.id\]: to \}\)\)/.test(panel) && /ice\.bulk\.unlinkRef/.test(panel));
}

/* ── F ─────────────────────────────────────────────────────────────────── */

section("F. THE FOOTER — THE SHARED SiteFooter, /home ONLY, AFTER „ZGŁOŚ BŁĄD”");
{
  // The app's chrome (moved verbatim from app/(app)/layout.tsx).
  const layout = read("components/layout/app-chrome.tsx");
  const switcher = read("components/seller-home/home-footer.tsx");
  const main = layout.indexOf("<FeedbackCTA />");
  const mainEnd = layout.lastIndexOf("</main>");
  const footer = layout.indexOf("<SiteFooter");
  check("F1 the footer is the public site's own component (imported, not copied)", /import \{ SiteFooter \} from "@\/components\/cms\/site-shell";/.test(layout)
    && !/<footer/.test(switcher) && count(read("components/cms/site-shell.tsx"), /export function SiteFooter/g) === 1);
  check("F2 order: the page (Nadchodzi last) → „Zgłoś błąd” (end of <main>) → the footer", main > 0 && mainEnd > main && footer > mainEnd);
  check("F3 /home only, decided by the page on screen (a client-side move between pages cannot leave it behind)",
    /usePathname\(\) === "\/home"/.test(switcher) && /<HomeFooter>\s*<SiteFooter/.test(layout));
  check("F4 it follows the theme (no forceDark) and the language (the layout's locale)", !/forceDark/.test(layout.slice(footer, footer + 200)) && /locale=\{appLocale\}/.test(layout));
  const css = read("app/globals.css");
  check("F5 its last row clears the phone navigation and the „Edytuj stronę” button", /--home-footer-room: var\(--dock-h\);/.test(css)
    && /html:has\(\[data-ice-launch\]:not\(\[data-ice-launch="compact"\]\)\) \[data-home-footer\]/.test(css)
    && /padding-bottom: calc\(1\.25rem \+ env\(safe-area-inset-bottom\) \+ var\(--home-footer-room\) \+ var\(--home-footer-fab\)\);/.test(css));
  check("F6 the footer gets no visibility switch (not a layout section)", !(HOME_SECTION_IDS as readonly string[]).includes("footer") && !/footer/.test(JSON.stringify(defaultHomeLayout().sections)));
  // 03.12.2026 (pre-launch): the info-page branch got its own „Zgłoś błąd” too — one per branch,
  // still only in this file; the work surface keeps exactly one at the end of its <main>.
  check("F7 „Zgłoś błąd” is mounted once per branch (work surface + info page), only in the chrome", count(layout, /<FeedbackCTA \/>/g) === 2);
  check("F8 the footer's data rides the layout's one batch (no serial await)", /getGlobalSections\(\),\s*getNavPages\(\),\s*getPublicSite\(supabase\),\s*\]\);/.test(layout));
}

/* ── G ─────────────────────────────────────────────────────────────────── */

section("G. THE SERVER — ADMIN ONLY, RE-VALIDATED, COMPARE-AND-SET, HISTORY");
{
  const server = read("lib/server/ice/home.ts");
  const sql = read("supabase/migrations/0170_home_layout.sql");
  check("G1 every read and write starts with requireIceAdmin (role + device step-up), on the server",
    (server.match(/await requireIceAdmin\(\)/g) ?? []).length === 2);
  check("G2 whatever the browser sends is normalized on the server before it is stored", /const layout = keepCounters\(normalizeHomeLayout\(input\.doc\), before\.layout\);/.test(server)
    && server.indexOf("normalizeHomeLayout(input.doc)") < server.indexOf('rpc("home_layout_write"'));
  check("G3 the database refuses a non-admin and writes only through the definer function (no direct table writes)",
    /if not public\.is_admin\(\) then raise exception 'not_admin'/.test(sql) && /revoke insert, update, delete on public\.home_layout from anon, authenticated;/.test(sql));
  check("G4 compare-and-set: a stale base is a conflict, never an overwrite; the editor then shows what is there now",
    /raise exception 'conflict'/.test(sql) && /throw new IceRefusal\("conflict", await readState\(supabase\)\)/.test(server)
    && /res\.error === "conflict" && res\.current/.test(read("components/ice/editor/layout-panel.tsx")));
  check("G5 every write is a history row (the same content_versions, target 'layout': before, after, author, date)",
    /insert into public\.content_versions \(target, key, locale, action, before, after, created_by\)/.test(sql) && /'layout', 'home'/.test(sql));
  check("G6 undo restores a state in the database (action 'restore'), from the session or from the history",
    /save\(\(\) => prev, "restore"/.test(read("components/ice/editor/layout-panel.tsx")) && /onRestoreLayout\(layoutDoc\(v\.before\)\)/.test(read("components/ice/editor/page-panels.tsx")));
  check("G7 a save re-renders /home for everyone and is audited", /revalidatePath\("\/home"\)/.test(server) && /action: "ice\.layout\.saved"/.test(server));
  check("G8 the public read gives the document only (no author, no drafts)", /returns jsonb/.test(sql) && /select jsonb_build_object\('doc', l\.doc, 'updated_at', l\.updated_at\)/.test(sql));
  check("G9 no parallel systems: media through media_slots (slotSave), history through content_versions, no second editor",
    !existsSync("lib/server/home-cms.ts") && !/create table[^;]*(home_media|home_history)/i.test(sql));
  check("G10 the stored document is bounded (200 kB) and versioned (v = 1)", /octet_length\(doc::text\) <= 200000/.test(sql) && /\(p_doc->>'v'\) is distinct from '1'/.test(sql));
}

/* ── H. 04.12.2026: tool bindings, the page's buttons (CTA), the theme ──── */

section("H. BINDINGS BY WHAT A TILE SHOWS, EDITABLE BUTTONS, LIGHT THEME");
{
  const d = defaultHomeLayout();
  const ba = Object.fromEntries(d.beforeAfter.map((e) => [e.id, e.item]));
  // 04.12.2026 (hotfix, intentional): bound by what each PAIR SHOWS — pair 2
  // (cage → a lifestyle scene with a rabbit) is GrovShot, not Packshot; every
  // caption key (`from`) is the bound tool's own, so PL / EN / DE agree.
  check("H1 before/after bound by what it shows: Miniaturka → ecommerce.thumbnail, Packshot → retouch, GrovShot → generator (ids, n, industry kept)",
    ba["ba-1"] === "ecommerce.thumbnail" && ba["ba-2"] === "generator" && ba["ba-3"] === "retouch" && ba["ba-4"] === "ecommerce.thumbnail"
    && ba["ba-5"] === "generator" && ba["ba-6"] === "retouch"
    && d.beforeAfter.map((e) => `${e.id}:${e.n}:${e.from}:${e.industry}`).join() === "ba-1:1:thumbnail:home_garden,ba-2:2:grovshot:beauty,ba-3:3:retouch:pets,ba-4:4:thumbnail:tools,ba-5:5:grovshot:fashion,ba-6:6:retouch:automotive");
  check("H2 banner 3 presents Packshot (retouch), the showcase GrovShot (generator); promo1/promo2 unchanged",
    sectionItem(d, "promo3") === "retouch" && PROMO_BANNERS.third.item === "retouch" && sectionItem(d, "showcase") === "generator" && SHOWCASE.item === "generator"
    && sectionItem(d, "promo1") === "generator" && sectionItem(d, "promo2") === "custom");
  check("H3 the routes behind them: retouch → /narzedzia/packshot, generator → /prompts (Generator GrovShot), custom → /generator (Własny prompt), ecommerce.thumbnail → /k/ecommerce/thumbnail",
    CATALOG_ITEMS.find((i) => i.key === "retouch")?.href === "/narzedzia/packshot" && CATALOG_ITEMS.find((i) => i.key === "generator")?.href === "/prompts"
    && CATALOG_ITEMS.find((i) => i.key === "custom")?.href === "/generator" && CATALOG_ITEMS.find((i) => i.key === "ecommerce.thumbnail")?.href === "/k/ecommerce/thumbnail");
  // The stored PROD shape before 0191 (old bindings) still renders the six only after the migration — the code never forces bindings on read.
  const old = normalizeHomeLayout({ ...d, beforeAfter: d.beforeAfter.map((e) => (e.id === "ba-4" ? { ...e, item: "ecommerce.packshot" } : e)) });
  check("H4 a read never rewrites a stored binding (the stored layout is fixed by migration 0191, not on every read)",
    old.beforeAfter.find((e) => e.id === "ba-4")?.item === "ecommerce.packshot");
  const sixVisible = pairCards(D(), T, "pl");
  check("H5 with every tool offered, all 6 tiles are drawn", sixVisible.length === 6);
  const mig = read("supabase/migrations/0191_home_layout_tool_bindings.sql");
  check("H6 0191 changes an item only when its id AND old binding match; idempotent (no write when nothing changed); a history row",
    /e->>'id' = 'ba-3' and e->>'item' = 'ecommerce\.context'/.test(mig) && /e->>'id' = 'ba-4' and e->>'item' = 'ecommerce\.packshot'/.test(mig)
    && /e->>'id' = 'ba-6' and e->>'item' = 'white_bg'/.test(mig) && /if v_doc = v_old\.doc then return; end if;/.test(mig)
    && /insert into public\.content_versions/.test(mig) && !/delete from|drop |truncate/i.test(mig));

  // 4.1 the picture opens the tool — a click, never a drag; never in edit mode.
  const live = html(createElement(SellerHomeView, { data: D(), t: T, locale: "pl" }));
  const editing = html(createElement(SellerHomeView, { data: D({ isAdmin: true, editing: true }), t: T, locale: "pl" }));
  const bacode = read("components/seller-home/before-after.tsx");
  check("H7 a before/after picture carries its tool's address (data-before-after-href) — and none in „Edytuj stronę”",
    count(live, /data-before-after-href="\/t\//g) === 6 && !/data-before-after-href/.test(editing));
  check("H8 …a click, not a gesture: a press becomes a drag past DRAG_SLOP, a drag swallows its click, the handle never navigates, no Link around the slider",
    /const DRAG_SLOP = 4;/.test(bacode) && /if \(!href \|\| was \|\| e\.defaultPrevented \|\| e\.button !== 0\) return;/.test(bacode)
    && /closest\("\[data-before-after-grip\]"\)/.test(bacode) && /dragged\.current = true; start\(e\);/.test(bacode) && !/<Link/.test(bacode)
    && [...live.matchAll(/<article [^>]*data-ba-card="[^"]+"[^>]*>/g)].length === 6
    && [...live.matchAll(/<article [^>]*data-ba-card="[^"]+"[^>]*>/g)].every((m) => {
      const from = m.index ?? 0;
      return !live.slice(from, live.indexOf("data-before-after=", from)).includes("<a ");
    }));

  // 5. the buttons.
  check("H9 every named button has a stable id and a section", HOME_CTA_IDS.length === 8 && HOME_CTA_IDS.every((id) => Boolean(CTA_SECTION[id])));
  check("H10 custom addresses: internal paths and https only — javascript:, data:, http:, //, credentials, spaces refused",
    cleanCtaHref("/plan") === "/plan" && cleanCtaHref("https://example.com/a?b=1") === "https://example.com/a?b=1"
    && [" javascript:alert(1)", "javascript:alert(1)", "data:text/html,x", "http://example.com", "//evil.com", "https://u:p@example.com", "/a b", "/a/../b", "JaVaScRiPt:x"]
      .every((v) => cleanCtaHref(v) === undefined));
  check("H11 a custom link to a tool's own route counts as that tool (incl. https://grovbase.com/…, a category, a sub-path)",
    hrefTool("/narzedzia/packshot") === "retouch" && hrefTool("https://grovbase.com/prompts?x=1") === "generator" && hrefTool("/k/ecommerce/thumbnail") === "ecommerce.thumbnail"
    && hrefTool("/k/moda") === "cat:moda" && hrefTool("/plan") === null && hrefTool("https://example.com/prompts") === null);
  const items = allLive();
  const base = resolveCta(d, "showcase", items, T, "pl");
  check("H12 default buttons: the showcase opens GrovShot, banner 3 Packshot with „Zrób packshot”",
    base?.href === "/t/generator" && resolveCta(d, "promo3", items, T, "pl")?.href === "/t/retouch" && resolveCta(d, "promo3", items, T, "pl")?.label === "sellerHome.promo.3.cta");
  const own = setCta(d, "promo1", { label: { pl: "Zacznij", en: "Start" }, link: "url", href: "/plan" });
  check("H13 own text per language (others keep the page's), custom URL", resolveCta(own, "promo1", items, T, "pl")?.label === "Zacznij"
    && resolveCta(own, "promo1", items, T, "de")?.label === "sellerHome.promo.1.cta" && resolveCta(own, "promo1", items, T, "pl")?.href === "/plan");
  const hiddenBtn = setCta(d, "promo2", { hidden: true });
  const page = html(createElement(SellerHomeView, { data: D({ layout: hiddenBtn }), t: T, locale: "pl" }));
  check("H14 hiding a button keeps its section (the banner stays, no button, no gap); edit mode draws it marked",
    page.includes('data-promo="promo2"') && !page.includes('data-promo-cta="promo2"')
    && /data-home-cta="promo2" data-home-cta-off="item"/.test(html(createElement(SellerHomeView, { data: D({ layout: hiddenBtn, isAdmin: true, editing: true }), t: T, locale: "pl" }))));
  const toHidden = setCta(d, "promo1", { link: "url", href: "/k/ecommerce/set" });
  check("H15 a button whose target a customer is not offered is not drawn — a custom URL to that tool's route included",
    resolveCta(toHidden, "promo1", allLive(["ecommerce.set"]), T, "pl") === null && ctaTargetItem(toHidden, "promo1") === "ecommerce.set"
    && layoutItems(toHidden).includes("ecommerce.set"));
  const twoThumbs = setCta(d, "thumbnails.head", { hidden: true });
  const tp = html(createElement(SellerHomeView, { data: D({ layout: twoThumbs }), t: T, locale: "pl" }));
  check("H16 Miniaturki's two buttons are independent (heading hidden, the gallery button stays)", !/data-try=/.test(tp) && /data-gallery-cta="ecommerce\.thumbnail"/.test(tp));
  check("H17 normalisation: unknown ids, bad links, over-long text dropped; nothing left → no `ctas` (the default document is unchanged)",
    normalizeHomeLayout({ ...d, ctas: { nope: { hidden: true }, promo1: { link: "url", href: "javascript:x" }, promo2: { label: { pl: "x".repeat(41) } } } }).ctas === undefined
    && layoutKey(normalizeHomeLayout(JSON.parse(JSON.stringify(d)))) === layoutKey(d) && !("ctas" in d)
    && JSON.stringify(normalizeHomeLayout(own).ctas) === JSON.stringify(own.ctas));
  check("H18 restore default = the entry removed", setCta(own, "promo1", null).ctas === undefined);
  check("H19 a tile's own link never leads into a tool the viewer is not offered (it opens its own tool instead)",
    tileState(S("retouch"), "/k/ecommerce/set", allLive(["ecommerce.set"])).href === "/t/retouch" && tileState(S("retouch"), "/plan", allLive()).href === "/plan");
  const panel = read("components/ice/editor/layout-panel.tsx");
  const pl = JSON.parse(read("lib/i18n/dictionaries/pl.json"));
  check("H20 the editor: text PL/EN/DE, tool (searchable, historical apart, customer visibility) or own URL, visibility, save / undo / restore default, the warning",
    /function CtaForm/.test(panel) && /function ToolPicker/.test(panel) && /HISTORICAL_ITEMS/.test(panel) && /data-cta-reset/.test(panel)
    && /store\.undo\(\)/.test(panel) && pl.ice.cta.hiddenWarn === "To narzędzie jest obecnie ukryte dla klientów. Przycisk nie będzie wyświetlany.");
  check("H21 the customer-visibility map is drawn only in edit mode", /data\.editing && data\.customerTools && <div hidden data-home-tool-visibility/.test(read("components/seller-home/seller-home.tsx"))
    && /const customerTools: Record<string, boolean> \| undefined = editing/.test(read("lib/server/seller-home.ts")));

  // 6. the theme.
  const layoutTsx = read("app/layout.tsx");
  const sync = read("components/layout/theme-color-sync.tsx");
  check("H22 light by default, never the system's: defaultTheme light, enableSystem false, \"system\" painted light before paint",
    /defaultTheme="light" enableSystem=\{false\}/.test(layoutTsx) && /value=\{\{ light: "light", dark: "dark", system: "light" \}\}/.test(layoutTsx)
    && !/prefers-color-scheme/.test(layoutTsx));
  check("H23 a saved light/dark is kept; only a legacy/unknown value is stored as light; nothing writes dark",
    /theme !== "light" && theme !== "dark"\) setTheme\("light"\)/.test(sync) && !/setTheme\("dark"\)/.test(sync));
  const css = read("app/globals.css");
  check("H24 the launch page follows the theme: its dark ramp only under .dark; no forceDark on its logo or footer",
    /:root\.dark \[data-launch-page\] \{\n  --bg: 13 8 19;/.test(css) && !/forceDark/.test(read("components/launch/launch-page.tsx")) && !/forceDark/.test(read("app/page.tsx")));
}

/* ── I. 04.12.2026 (hotfix): tablet graphics, pairs bound by what they show ─ */

section("I. TABLET FILES (3 BANNERS + THE BIG TILE), PAIRS BY WHAT THEY SHOW");
{
  // 1. the big tile („Gotowe zdjęcia w 3 krokach”) takes a tablet file like a banner, editable.
  const spec = slotSpec(SHOWCASE.visual.configKey);
  check("I1 the showcase's big tile accepts its own tablet file in „Edytuj stronę” (spec.tablet), without becoming a banner",
    Boolean(spec?.tablet) && !spec?.banner && Boolean(spec?.video));
  const vis = (tablet?: string): ResolvedSlot => ({
    key: SHOWCASE.visual.configKey, mediaType: "image", alt: "", fit: "cover", position: "center center", autoplay: false, muted: true, loop: false, controls: false,
    desktop: "https://cdn.example/visual.webp", desktopWidth: 1080, desktopHeight: 1350, ...(tablet ? { tablet } : {}),
  } as ResolvedSlot);
  const withTab = html(createElement(Showcase, { data: D(), t: T, home: { slots: { [SHOWCASE.visual.configKey]: vis("https://grovbase.com/home-media/tablet/showcase-3-kroki-1536x960.jpeg") }, locale: "pl" }, locale: "pl" }));
  const without = html(createElement(Showcase, { data: D(), t: T, home: { slots: { [SHOWCASE.visual.configKey]: vis() }, locale: "pl" }, locale: "pl" }));
  check("I2 with a tablet file: shown ONLY at 768–1023 px, WHOLE (object-contain), in the 8:5 frame; the main file hidden there only",
    /<img[^>]*data-showcase-tablet=""[^>]*class="absolute inset-0 hidden h-full w-full object-contain md:max-lg:block"/.test(withTab)
    && withTab.includes('class="absolute inset-0 md:max-lg:hidden"') && SHOWCASE.frame.tablet.width / SHOWCASE.frame.tablet.height === 1536 / 960);
  check("I3 without one: exactly as before (no tablet image, the main file everywhere)",
    !without.includes("data-showcase-tablet") && !without.includes("md:max-lg:hidden"));
  const panel = read("components/ice/editor/media-panel.tsx");
  check("I4 the editor's field: choose / remove the tablet file (same chooser, save, undo, history), preview whole",
    /spec\.tablet && !spec\.banner && \(/.test(panel) && /data-slot-tablet/.test(panel) && /fit=\{whole \? "contain" : state\.fit\}/.test(panel)
    && ["pl", "en", "de"].every((l) => { const d = JSON.parse(read(`lib/i18n/dictionaries/${l}.json`)) as { ice: { media: Record<string, string> } }; return Boolean(d.ice.media.tabletFile && d.ice.media.tabletFileHint?.includes("{ratio}")); }));
  // 2. the delivered files, byte for byte, where the library rows point.
  const files: Record<string, string> = {
    "promo1-grovshot-1350x1080.jpeg": "781b3b8b937dba4fdc7dffec5a13ed67bcbddce5132fbbc11a91c8a812e8e607",
    "promo2-wlasny-prompt-1350x1080.jpeg": "c0eb65e345229c0b871558e630ea9701d7e1a8fd8f376d073cc3a573832097a9",
    "promo3-packshot-1350x1080.jpeg": "2bf6e2505822842f1611d7ab2dd7b906a2aebee138bcfd73172a34168dc82497",
    "showcase-3-kroki-1536x960.jpeg": "76410a520fb95187f9139d4e277df73af1b882310f90fcba9f671c5919009471",
  };
  const mig = read("supabase/migrations/0193_home_tablet_media_and_pair_bindings.sql");
  check("I5 the four delivered JPEGs are served unchanged (sha256) and 0193 registers each one, to its own slot only",
    Object.entries(files).every(([f, sha]) => createHash("sha256").update(readFileSync(`public/home-media/tablet/${f}`)).digest("hex") === sha && mig.includes(`https://grovbase.com/home-media/tablet/${f}`))
    && /\('homeMedia\.promo\.1',\s+'https:\/\/grovbase\.com\/home-media\/tablet\/promo1-grovshot/.test(mig)
    && /\('homeMedia\.promo\.2',\s+'https:\/\/grovbase\.com\/home-media\/tablet\/promo2-wlasny-prompt/.test(mig)
    && /\('homeMedia\.promo\.3',\s+'https:\/\/grovbase\.com\/home-media\/tablet\/promo3-packshot/.test(mig)
    && /\('homeMedia\.showcase\.visual', 'https:\/\/grovbase\.com\/home-media\/tablet\/showcase-3-kroki/.test(mig)
    && /and s\.tablet_media_id is null/.test(mig) && !/delete from|drop |truncate/i.test(mig.replace(/^--.*$/gm, "")));
  // 3. the pairs: caption = the bound tool's own name, in every language; link = its tool.
  const cards = pairCards(D(), T, "pl");
  const byN = Object.fromEntries(cards.map((c) => [c.n, `${c.item}|${c.name}`]));
  check("I6 pair 2 (the rabbit scene) is Generator GrovShot → generator, not Packshot; every caption names its own tool",
    byN[2] === "generator|sellerHome.tool.grovshot.name" && byN[1] === "ecommerce.thumbnail|sellerHome.tool.thumbnail.name"
    && byN[3] === "retouch|sellerHome.tool.retouch.name" && byN[4] === "ecommerce.thumbnail|sellerHome.tool.thumbnail.name"
    && byN[5] === "generator|sellerHome.tool.grovshot.name" && byN[6] === "retouch|sellerHome.tool.retouch.name");
  check("I7 those names exist in PL / EN / DE (Generator GrovShot, Packshot, Miniaturka / Thumbnail / Vorschaubild)",
    ["pl", "en", "de"].every((l) => { const d = JSON.parse(read(`lib/i18n/dictionaries/${l}.json`)) as { sellerHome: { tool: Record<string, { name: string }> } };
      return d.sellerHome.tool.grovshot.name === "Generator GrovShot" && d.sellerHome.tool.retouch.name === "Packshot" && Boolean(d.sellerHome.tool.thumbnail.name); }));
  const rendered = html(createElement(SellerHomeView, { data: D(), t: T, locale: "pl" }));
  check("I8 heading link and picture of pair 2 lead to the GrovShot generator (one binding, the same resolver for guest and customer)",
    /data-ba-link="generator" href="\/t\/generator"|href="\/t\/generator"[^>]*data-ba-link="generator"/.test(rendered)
    && /data-ba-card="ba2"[\s\S]*?data-before-after-href="\/t\/generator"/.test(rendered));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log(`${failed} HOME-LAYOUT TEST(S) FAILED`);
  process.exit(1);
}
