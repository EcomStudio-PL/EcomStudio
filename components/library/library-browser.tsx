"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownAZ, Check, ChevronDown, ChevronLeft, ChevronRight, Download, Film, Heart, Image as ImageIcon,
  LayoutGrid, List, Loader2, Lock, Maximize2, Play, SlidersHorizontal, Trash2, Wrench, X,
} from "lucide-react";
import { toast } from "@/lib/notify";
import { useI18n } from "@/lib/i18n/provider";
import { createClient } from "@/lib/supabase/client";
import type { GalleryItem, GalleryPage } from "@/lib/server/gallery";
import { libraryKey, patchLibrary, readLibrary, writeLibrary } from "@/lib/library-cache";
import { LIBRARY_PAGE_DEFAULT, LIBRARY_PAGE_SIZES, parseLibraryPageSize, type LibraryPageSize } from "@/lib/gallery-page";
import { ImageDetails } from "@/components/genv3/image-details";
import { assetAspect, aspectCss } from "@/lib/asset-ratio";
import { useRatioGrid } from "@/components/gallery/ratio-grid";
import { saveBlob, saveImageFrom, stamp } from "@/lib/save-image";
import { cn } from "@/lib/utils";
import { useTrialUnlock } from "@/components/trial-watermark/unlock-dialog";
import { useTrialBulkUnlock } from "@/components/trial-watermark/bulk-dialog";
import { TrialLockButton, TrialLockChip, useTrialDays } from "@/components/trial-watermark/lock";
import { patchAsset, type TrialAssetPatch } from "@/components/trial-watermark/model";
import { FavoriteButton, FavoriteRing } from "@/components/media/favorite-button";
import { useFavoriteToggle } from "@/lib/favorites/use-favorite-toggle";
import { favoriteCountAction } from "@/app/actions/favorites";
import { takeSettled } from "@/lib/inflight/store";
import { InflightRow, tileAspect, useInflightTiles } from "@/components/inflight/inflight-section";
import { InflightTileView } from "@/components/inflight/inflight-tile";

/**
 * BIBLIOTEKA — the asset manager.
 *
 * ONE DATA LAYER, NOT A SECOND ONE. Everything here is the same projection the
 * generator's gallery reads (`lib/server/gallery.ts`) through the same
 * endpoint (`/api/generations`): keyset-paginated, prompt-safe, and already
 * signing a small derivative beside every original. The library used to have
 * its own query — `listAssets`, sixty rows, no cursor — which signed and
 * shipped every full-size render in the workspace on every visit. That query
 * is gone; nothing about generations, credits or permissions moved with it.
 *
 * WHAT MAKES IT FEEL INSTANT, in the order it matters:
 *   · The grid loads `thumbUrl` — a 640px WebP of about 50KB — where it used
 *     to load the original, which is megabytes. Everything else is arithmetic
 *     next to that.
 *   · The first page is rendered on the server into the HTML, so the shelf is
 *     on screen before any JavaScript asks a question.
 *   · PAGES (03.12.2026): 10 / 25 / 50 / 100 results per page (default 25,
 *     remembered in this browser), Previous · page number · Next below the
 *     grid. A page REPLACES the grid; the limit counts results (generations —
 *     one result's files are never split across pages). Next continues right
 *     after the last result on screen (keyset `created_at|id`, the server's
 *     own cursor format), so nothing is duplicated or skipped. A change of
 *     filter or size goes back to page 1.
 *   · Leaving and coming back paints from `lib/library-cache` — the pages
 *     already fetched — and revalidates the page behind it.
 *   · A favourite, a delete or a selection patches the item in place. None of
 *     them refetches the collection.
 *
 * EVERY TILE RESERVES ITS BOX before the picture exists, so nothing below it
 * moves when one arrives.
 */

type View = "grid" | "list";
type Order = "desc" | "asc";
type Shelf = "image" | "video";

/** Tile widths the density control steps through, narrow to wide. */
const DENSITY = [132, 168, 210, 260, 320] as const;
const DEFAULT_DENSITY = 2;

/** How many missing derivatives one visit asks the server to make. */
const BACKFILL_BATCH = 6;

/**
 * Merge a freshly fetched page one over what the session already had: the
 * fresh rows lead (newest first, freshly signed), and everything the session
 * had paged past that the fresh page does not mention keeps its place behind
 * them. Replacing outright would throw away deep pagination and strand the
 * customer in blank space below the end of a 24-item grid.
 */
function mergeHead(fresh: GalleryItem[], old: GalleryItem[]): GalleryItem[] {
  const head = new Set(fresh.map((i) => i.assetId));
  return [...fresh, ...old.filter((i) => !head.has(i.assetId))];
}

/** The one view the server renders into the HTML: photos, newest first,
 *  page one at the default size. */
const SERVER_KEY = libraryKey({ type: "image", fav: false, order: "desc", size: LIBRARY_PAGE_DEFAULT, page: 0 });

/** The customer's page size, remembered on this device (a convenience only). */
const SIZE_STORE = "gb.library.pageSize";

/** The keyset cursor right after `item` — the same `${created_at}|${id}` the
 *  server hands out, built from what is ON SCREEN, so a page that gained a new
 *  result at its head or lost one to a deletion continues exactly after its
 *  last visible result: nothing skipped, nothing shown twice. */
const cursorAfter = (item: GalleryItem) => `${item.createdAt}|${item.generationId}`;

/** At most `n` generations (the unit a page counts), in order — a generation's
 *  images are never split across two pages. */
function capGenerations(items: GalleryItem[], n: number): { items: GalleryItem[]; cut: boolean } {
  const gens = new Set<string>();
  const out: GalleryItem[] = [];
  for (const i of items) {
    if (!gens.has(i.generationId)) {
      if (gens.size >= n) return { items: out, cut: true };
      gens.add(i.generationId);
    }
    out.push(i);
  }
  return { items: out, cut: false };
}

export function LibraryBrowser({ first, locale, trialLocked = 0, unlockAssetId = null, openGenerationId = null, favoriteCount = null }: {
  first: GalleryPage;
  locale: string;
  /** Locked trial originals of the workspace (the page's summary); 0 when none or unknown. */
  trialLocked?: number;
  /** `?unlock=<uuid>` — back from the checkout for this image: open its unlock dialog. */
  unlockAssetId?: string | null;
  /** `?open=<generation>` — from a "ready" notification: open that result. */
  openGenerationId?: string | null;
  /** Liked pictures on the photo shelf, counted by the server (null: unknown). */
  favoriteCount?: number | null;
}) {
  const { t } = useI18n();

  const [shelf, setShelf] = useState<Shelf>("image");
  const [view, setView] = useState<View>("grid");
  const [density, setDensity] = useState(DEFAULT_DENSITY);
  const [favOnly, setFavOnly] = useState(false);
  const [order, setOrder] = useState<Order>("desc");
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [items, setItems] = useState<GalleryItem[]>(first.items);
  /** Non-null while there is a page after this one (the server's own answer). */
  const [cursor, setCursor] = useState<string | null>(first.nextCursor);
  const [loading, setLoading] = useState(false);
  const [booted, setBooted] = useState(false);

  /**
   * NUMBERED PAGES (pre-launch). The customer picks 10 / 25 / 50 / 100 results
   * per page and moves with Previous / Next; one page is exactly one request
   * of that size — nothing is appended underneath, and the whole library is
   * never loaded. A change of shelf, filter, order or size starts at page 1.
   */
  const [pageSize, setPageSize] = useState<LibraryPageSize>(LIBRARY_PAGE_DEFAULT);
  const [page, setPage] = useState(0);
  /** Where each visited page starts (its cursor), per list. starts[0] = null. */
  const starts = useRef<Map<string, (string | null)[]>>(new Map());
  const topRef = useRef<HTMLDivElement>(null);

  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<GalleryItem | null>(null);

  const seenKey = useRef<string>("");
  /** Assets this session has already asked to have a derivative made for. */
  const tried = useRef<Set<string>>(new Set());
  /** True while a backfill run is in flight, so a re-render cannot start a second. */
  const backfilling = useRef(false);
  /** Bumped to refetch the current page in place (after a deletion). */
  const [reload, setReload] = useState(0);

  const listKey = libraryKey({ type: shelf, fav: favOnly, order, size: pageSize });
  const key = libraryKey({ type: shelf, fav: favOnly, order, size: pageSize, page });
  const fmt = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "Europe/Warsaw" }), [locale]);

  // The remembered size, read after mount (the server rendered the default).
  useEffect(() => {
    try {
      const v = window.localStorage.getItem(SIZE_STORE);
      if (v) setPageSize(parseLibraryPageSize(v));
    } catch { /* storage blocked: the default stands */ }
  }, []);

  // Any change of list (shelf, favourites, order, size) starts at page 1.
  const firstList = useRef(true);
  useEffect(() => {
    if (firstList.current) { firstList.current = false; return; }
    setPage(0);
    setPicked(new Set());
  }, [listKey]);

  const startOf = useCallback((k: string, n: number): string | null => starts.current.get(k)?.[n] ?? null, []);

  const url = useCallback((from: string | null) => {
    const p = new URLSearchParams({ limit: String(pageSize), type: shelf, order, library: "1" });
    if (favOnly) p.set("fav", "1");
    if (from) p.set("cursor", from);
    return `/api/generations?${p}`;
  }, [shelf, favOnly, order, pageSize]);

  /**
   * SHOWING ONE PAGE. The server-rendered page one is used as it is; a page
   * the session has seen is painted from cache at once and revalidated
   * underneath (never a blank grid); a new page is one request with skeletons.
   * A page REPLACES what was on screen — it is a page, not a longer list.
   */
  useEffect(() => {
    const fetchKey = `${key}#${reload}`;
    if (seenKey.current === fetchKey) return;
    const firstBoot = seenKey.current === "";
    seenKey.current = fetchKey;

    if (firstBoot && key === SERVER_KEY) {
      writeLibrary(key, { items: first.items, cursor: first.nextCursor, scrollY: 0 });
      setItems(first.items);
      setCursor(first.nextCursor);
      setBooted(true);
      return;
    }

    const cached = reload === 0 ? readLibrary(key) : null;
    if (cached) {
      setItems(cached.items);
      setCursor(cached.cursor);
      setBooted(true);
    } else if (reload === 0) {
      setItems([]);
      setCursor(null);
    }
    setLoading(true);

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(url(startOf(listKey, page)), { cache: "no-store" });
        const json = await res.json() as { ok: boolean; items?: GalleryItem[]; nextCursor?: string | null };
        if (cancelled || !json.ok || !json.items) return;
        setItems(json.items);
        setCursor(json.nextCursor ?? null);
        writeLibrary(key, { items: json.items, cursor: json.nextCursor ?? null, scrollY: 0 });
      } catch { /* the cached page stays on screen */ }
      finally { if (!cancelled) { setLoading(false); setBooted(true); } }
    })();
    return () => { cancelled = true; };
  }, [key, listKey, page, reload, url, first, startOf]);

  const goTo = useCallback((n: number) => {
    if (n < 0 || loading) return;
    if (n > page) {
      // Next: continue right after the last result ON SCREEN.
      const last = items[items.length - 1];
      if (!last || !cursor) return;
      const list = [...(starts.current.get(listKey) ?? [null])];
      list[n] = cursorAfter(last);
      list.length = n + 1;
      starts.current.set(listKey, list);
      // A later page's cached copy may start elsewhere now — fetch it fresh.
      writeLibrary(libraryKey({ type: shelf, fav: favOnly, order, size: pageSize, page: n }), { items: [], cursor: null, scrollY: 0, stamp: 0 });
    }
    setPicked(new Set());
    setPage(n);
    requestAnimationFrame(() => topRef.current?.scrollIntoView({ block: "start", behavior: "auto" }));
  }, [loading, page, items, cursor, listKey, shelf, favOnly, order, pageSize]);

  // What `settle` (a stable callback) needs to know about the current view.
  const pageRef = useRef(page); pageRef.current = page;
  const sizeRef = useRef(pageSize); sizeRef.current = pageSize;
  const orderRef = useRef(order); orderRef.current = order;

  const chooseSize = useCallback((v: string) => {
    const size = parseLibraryPageSize(v);
    setPageSize(size);
    try { window.localStorage.setItem(SIZE_STORE, String(size)); } catch { /* not remembered */ }
  }, []);

  /**
   * THE DERIVATIVE BACKFILL, for what is actually on screen.
   *
   * Assets made before the generator wrote thumbnails have none, and the grid
   * falls back to the original for those — the old behaviour, megabytes a
   * tile. Rather than a migration over a history nobody may ever open, the
   * first few such items in the current page are handed to
   * `/api/library/thumb` one at a time, after the page has painted. Six at a
   * time, sequential, and only ever for items already fetched: it is a trickle
   * that costs the customer nothing and makes the next visit fast.
   */
  useEffect(() => {
    if (!booted) return;
    // The queue lives in a ref, and every asset is attempted ONCE per session.
    // Reading `items` in the dependency array instead would re-arm this effect
    // on its own `setItems` — cancelling the loop after each success and
    // restarting it — which turns "a few, after paint" into an unbounded
    // one-at-a-time trickle with a full re-render per thumbnail.
    const queue = items.filter((i) =>
      !i.hasThumb && i.assetType === "image" && !tried.current.has(i.assetId));
    if (queue.length === 0 || backfilling.current) return;
    backfilling.current = true;

    let cancelled = false;
    void (async () => {
      try {
        for (const item of queue.slice(0, BACKFILL_BATCH)) {
          if (cancelled) return;
          tried.current.add(item.assetId);
          try {
            const res = await fetch("/api/library/thumb", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ assetId: item.assetId }),
            });
            const json = await res.json() as { ok: boolean; url?: string | null; previewUrl?: string | null };
            if (cancelled || !json.ok || !json.url) continue;
            setItems((prev) => prev.map((i) => i.assetId === item.assetId
              ? { ...i, thumbUrl: json.url!, hasThumb: true, previewUrl: json.previewUrl ?? i.previewUrl }
              : i));
          } catch { /* the original is still on screen; try again next visit */ }
        }
      } finally { backfilling.current = false; }
    })();
    return () => { cancelled = true; backfilling.current = false; };
  }, [booted, items]);

  /* ── acting on items ───────────────────────────────────────────────────── */

  const togglePick = (id: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  /**
   * ULUBIONE V2. Favourite is per GENERATION — every asset of it moves
   * together, which is what the RPC does and what the heart has always meant
   * here. The heart, the image view and the counter change at once; the save
   * (useFavoriteToggle) serialises fast clicks and puts the last confirmed
   * state back if the server refuses.
   */
  const [favCount, setFavCount] = useState<number | null>(favoriteCount);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const applyFavorite = useCallback((generationId: string, value: boolean) => {
    // The counter moves by the pictures of this generation on this shelf —
    // the ones whose heart actually changed.
    const moved = itemsRef.current.filter((i) => i.generationId === generationId && i.favorite !== value).length;
    if (moved > 0) setFavCount((n) => (n === null ? n : Math.max(0, n + (value ? moved : -moved))));
    const apply = (list: GalleryItem[]) =>
      list.map((i) => (i.generationId === generationId ? { ...i, favorite: value } : i));
    setItems(apply);
    patchLibrary(apply);
  }, []);
  const favoriteFailed = useCallback(() => toast.error(t("library.favFailed")), [t]);
  // A favourites-only view drops what was just un-liked once the server has
  // it, without asking for the shelf again — as it always has.
  const favOnlyRef = useRef(favOnly);
  favOnlyRef.current = favOnly;
  const favoriteSaved = useCallback((generationId: string, value: boolean) => {
    if (favOnlyRef.current && !value) setItems((list) => list.filter((i) => i.generationId !== generationId));
  }, []);
  const saveFavorite = useFavoriteToggle(applyFavorite, favoriteFailed, favoriteSaved);
  function toggleFavorite(item: GalleryItem) {
    void saveFavorite(item.generationId, item.favorite);
  }
  // The counter belongs to the shelf: the server's figure for photos arrives
  // with the page; a video shelf (or a return to photos) asks once.
  const countedShelf = useRef<Shelf>("image");
  useEffect(() => {
    if (countedShelf.current === shelf) return;
    countedShelf.current = shelf;
    let live = true;
    void favoriteCountAction(shelf === "video" ? "video" : "image").then((n) => { if (live) setFavCount(n); });
    return () => { live = false; };
  }, [shelf]);

  /**
   * DELETING IS PER GENERATION, because that is what the database offers:
   * `delete_generation` is the definer RPC that checks membership, removes the
   * rows and hands back the storage paths. There is no per-asset primitive,
   * and inventing one here would mean a second deletion path with its own
   * permission story.
   *
   * So a selection is resolved to the DISTINCT generations behind it and each
   * is deleted once — and the confirmation says plainly that the other images
   * from the same generation go with it, because they do.
   */
  async function removeSelected() {
    if (picked.size === 0 || busy) return;
    const gens = [...new Set(items.filter((i) => picked.has(i.assetId)).map((i) => i.generationId))];
    await removeGenerations(gens);
  }

  /** The details view deletes the one image it is showing — the same
   *  per-generation primitive, for a selection of exactly one. */
  async function removeOne(item: GalleryItem) {
    if (busy) return;
    setPreview(null);
    await removeGenerations([item.generationId]);
  }

  async function removeGenerations(gens: string[]) {
    if (gens.length === 0 || busy) return;
    if (!window.confirm(t("library.confirmDelete"))) return;
    setBusy(true);
    try {
      const done: string[] = [];
      for (const generationId of gens) {
        const res = await fetch("/api/generations/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ generationId }),
        });
        if (res.ok) done.push(generationId);
      }
      if (done.length === 0) { toast.error(t("common.error")); return; }
      const gone = new Set(done);
      const apply = (list: GalleryItem[]) => list.filter((i) => !gone.has(i.generationId));
      // The removed items leave every cached view too, so going to another
      // shelf and back cannot resurrect them.
      setItems(apply);
      patchLibrary(apply);
      setPicked(new Set());
      // The page refills from its own start (the next results move up).
      setReload((r) => r + 1);
      toast.success(t("library.deleted", { n: done.length }));
      if (done.length < gens.length) toast.error(t("common.error"));
    } catch { toast.error(t("common.error")); }
    finally { setBusy(false); }
  }

  /** ONE IMAGE. The share sheet on a phone, a real download everywhere else —
   *  and never a trip to the storage host. */
  async function downloadOne(item: GalleryItem) {
    try {
      // No toast on success: a share sheet that closed, or a file that
      // landed in Downloads, is its own confirmation.
      await saveImageFrom(item.url, { seed: item.product ?? item.model });
    } catch { toast.error(t("genv3.downloadFailed")); }
  }

  async function downloadSelected() {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    try {
      const paths = items.filter((i) => picked.has(i.assetId)).map((i) => i.path);
      const res = await fetch("/api/library/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths }),
      });
      if (!res.ok) { toast.error(t("common.error")); return; }
      await saveBlob(await res.blob(), `grovbase-${stamp()}.zip`);
      setPicked(new Set());
    } catch { toast.error(t("common.error")); }
    finally { setBusy(false); }
  }

  /* ── the trial watermark ───────────────────────────────────────────────── */

  // How many locked images the workspace still has. The page counts them on
  // the server; every unlock here counts down, so the bulk button never
  // offers what is already done.
  const [lockedLeft, setLockedLeft] = useState(trialLocked);
  useEffect(() => { setLockedLeft(trialLocked); }, [trialLocked]);

  /** One image now points at its clean file — here, and (via the hooks) in
   *  every cached shelf. Per ASSET: the job's other images are untouched. */
  const applyUnlock = useCallback((assetId: string, patch: Partial<TrialAssetPatch>) => {
    setItems((list) => patchAsset(list, assetId, patch));
  }, []);
  const trialUnlock = useTrialUnlock({
    onUnlocked: (assetId, patch, { wasLocked }) => {
      applyUnlock(assetId, patch);
      if (wasLocked) setLockedLeft((n) => Math.max(0, n - 1));
    },
  });
  const trialBulk = useTrialBulkUnlock({ onUnlocked: applyUnlock, onSettled: setLockedLeft });

  function unlockAll() {
    // The paywall, if there is one, is shown once — for a locked image the
    // customer can see. With none on screen the server is asked directly.
    trialBulk.start(items.find((i) => i.trial?.state === "locked") ?? null, lockedLeft);
  }

  /**
   * BACK FROM THE CHECKOUT. `?unlock=<uuid>` opens that image's dialog in its
   * waiting state (the plan activates when the webhook lands). The parameter
   * is dropped from the address at once, so a reload or a shared link does
   * not reopen it; the page's own server render is not repeated for that.
   */
  const unlockOpened = useRef(false);
  useEffect(() => {
    if (!unlockAssetId || unlockOpened.current) return;
    unlockOpened.current = true;
    const known = items.find((i) => i.assetId === unlockAssetId);
    trialUnlock.start(known ?? { assetId: unlockAssetId }, "checkout_return", { confirming: true });
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("unlock");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch { /* the address keeps the parameter; nothing else depends on it */ }
    // Once per arrival — `items` is read for a preview, not watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlockAssetId]);

  /**
   * FROM A "READY" NOTIFICATION. `?open=<generation>` opens that result's
   * image view once it is on the shelf (a fresh result is on page one), and
   * the parameter leaves the address so a reload does not reopen it.
   */
  const openedFromLink = useRef(false);
  useEffect(() => {
    if (!openGenerationId || openedFromLink.current || !booted) return;
    const hit = items.find((i) => i.generationId === openGenerationId);
    openedFromLink.current = true;
    if (hit) setPreview(hit);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("open");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch { /* the address keeps it; nothing depends on it */ }
  }, [openGenerationId, booted, items]);

  /* ── the toolbar ───────────────────────────────────────────────────────── */

  const tile = DENSITY[density];
  const empty = booted && !loading && items.length === 0;
  const generationCount = useMemo(() => new Set(items.map((i) => i.generationId)).size, [items]);

  // GENERACJE W TOKU V2: every tool's in-progress tiles, on the photo shelf.
  // The same tiles the tools show, with the same status and clock; they lead
  // the grid on the default view and get their own "W trakcie" row when a
  // filter or another order is on. A finished one joins the shelf in place.
  const tiles = useInflightTiles(shelf === "image" ? "all" : undefined);
  const tilesInGrid = view === "grid" && !favOnly && order === "desc";
  const settle = useCallback((id: string) => {
    const done = takeSettled(id);
    if (!done || done.items.length === 0) return;
    // A finished result belongs at the head of page 1 (newest first, all
    // results). The page keeps its size: what it pushes out is on page 2.
    if (pageRef.current !== 0 || favOnlyRef.current || orderRef.current !== "desc") return;
    setItems((prev) => {
      const { items: capped, cut } = capGenerations(mergeHead(done.items, prev), sizeRef.current);
      if (cut) setCursor((c) => c ?? "more");
      return capped;
    });
  }, []);

  // THE GALLERY'S ROW HEIGHT. The density slider used to be a column WIDTH;
  // in a justified layout the honest unit is a row HEIGHT, so the same five
  // steps are read that way. `gallery-justified` in globals.css shortens the
  // row on a phone, where a 210px row would fit a single 16:9 tile across the
  // whole screen.
  const grid = useRatioGrid({ row: tile, gap: 10 });
  // What shape the "loading more" placeholders should take: whatever the
  // shelf is already full of.
  const pendingAspect = items.length > 0 ? assetAspect(items[items.length - 1]) : 1;

  return (
    <div className="min-w-0" ref={topRef}>
      {/* THE BAR. Left: what you are looking at and how. Right: what you have
          picked and how it is ordered. On a phone the same two halves stack
          into one scroll-free row of compact controls. */}
      <div data-library-toolbar
        className="mb-3 flex flex-wrap items-center gap-2 sm:mb-4 sm:gap-2.5">
        <Segmented
          options={[
            { key: "image", label: t("library.photos"), icon: ImageIcon },
            { key: "video", label: t("library.videos"), icon: Film },
          ]}
          value={shelf}
          onChange={(v) => { setShelf(v as Shelf); setPicked(new Set()); }}
        />

        <Segmented
          compact
          options={[
            { key: "grid", label: t("library.viewGrid"), icon: LayoutGrid, iconOnly: true },
            { key: "list", label: t("library.viewList"), icon: List, iconOnly: true },
          ]}
          value={view}
          onChange={(v) => setView(v as View)}
        />

        {/* DENSITY — the mockup's slider. Hidden on a phone, where two columns
            is the only sensible answer and a slider is a control nobody asked
            for taking the width of the screen. */}
        {view === "grid" && (
          <div className="hidden items-center gap-2 rounded-xl border border-line bg-sunken/60 px-2.5 py-1.5 md:flex">
            <LayoutGrid size={13} aria-hidden className="shrink-0 text-faint" />
            <input
              type="range"
              min={0}
              max={DENSITY.length - 1}
              step={1}
              value={density}
              onChange={(e) => setDensity(Number(e.target.value))}
              aria-label={t("library.density")}
              className="gb-range h-1 w-24 cursor-pointer appearance-none rounded-full bg-[rgb(var(--ink)/0.14)] lg:w-28"
            />
            <LayoutGrid size={16} aria-hidden className="shrink-0 text-faint" />
          </div>
        )}

        <span className="flex-1" />

        {/* "Usuń znak wodny ze wszystkich" — every locked image of the
            workspace, not just the loaded page or the selection. On a phone
            it takes its own last line of the bar instead of squeezing it. */}
        {shelf === "image" && lockedLeft > 0 && (
          <button type="button" onClick={unlockAll} disabled={trialBulk.open} data-trial-unlock-all
            className="order-last inline-flex h-9 w-full items-center justify-center gap-2 rounded-xl border border-[rgb(var(--accent)/0.45)] bg-[rgb(var(--accent)/0.12)] px-3.5 text-[12.5px] font-semibold text-ink transition-colors hover:bg-[rgb(var(--accent)/0.18)] sm:order-none sm:w-auto">
            <Lock size={14} aria-hidden className="text-accent" />
            {t("genv3.wm.bulkCta", { n: lockedLeft })}
          </button>
        )}

        {/* The count only exists once there is something to count — on every
            width, not just on a phone. */}
        {picked.size > 0 && (
          <span className="inline-flex h-9 items-center gap-2 rounded-xl border border-[rgb(var(--accent)/0.35)] bg-[rgb(var(--accent)/0.12)] px-3 text-[12.5px] font-semibold text-ink">
            {t("library.selected", { n: picked.size })}
            <button type="button" onClick={() => setPicked(new Set())}
              aria-label={t("library.clearSelection")}
              className="-mr-1 flex h-6 w-6 items-center justify-center rounded-lg text-muted transition-colors hover:text-ink">
              <X size={13} aria-hidden />
            </button>
          </span>
        )}

        <button
          type="button"
          onClick={() => { setFavOnly((v) => !v); setPicked(new Set()); }}
          aria-pressed={favOnly}
          title={t("library.onlyFavorites")}
          aria-label={t("library.onlyFavorites")}
          data-favorites-filter
          className={cn(
            "flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-xl border px-2 transition-colors duration-200",
            favOnly
              ? "border-favorite/45 bg-favorite/12 text-favorite"
              : "border-line bg-sunken/60 text-muted hover:text-ink",
          )}
        >
          <Heart size={15} aria-hidden fill={favOnly ? "currentColor" : "none"} />
          {favCount !== null && favCount > 0 && (
            <span className="text-[12px] font-semibold tabular-nums" data-favorites-count>{favCount}</span>
          )}
        </button>

        {/* PAGE SIZE — "25 / str." in the bar from sm up; a phone gets the
            same choice as a compact number-only select, so the bar keeps one row. */}
        {(["desktop", "phone"] as const).map((v) => (
          <label key={v} data-library-page-size={v}
            className={cn("relative h-9 items-center", v === "desktop" ? "hidden sm:flex" : "flex sm:hidden")}>
            <span className="sr-only">{t("library.perPage")}</span>
            <select
              value={pageSize}
              onChange={(e) => chooseSize(e.target.value)}
              aria-label={t("library.perPage")}
              className={cn("h-9 appearance-none rounded-xl border border-line bg-sunken/60 text-[12.5px] font-semibold tabular-nums text-ink outline-none transition-colors hover:border-[rgb(var(--accent)/0.35)]",
                v === "desktop" ? "pl-3 pr-8" : "pl-2.5 pr-6")}
            >
              {LIBRARY_PAGE_SIZES.map((n) => (
                <option key={n} value={n}>{v === "desktop" ? t("library.perPageOption", { n }) : n}</option>
              ))}
            </select>
            <ChevronDown size={13} aria-hidden className={cn("pointer-events-none absolute text-faint", v === "desktop" ? "right-2.5" : "right-1.5")} />
          </label>
        ))}

        <label className="relative hidden h-9 items-center sm:flex">
          <span className="sr-only">{t("library.sort")}</span>
          <select
            value={order}
            onChange={(e) => setOrder(e.target.value as Order)}
            className="h-9 appearance-none rounded-xl border border-line bg-sunken/60 pl-3 pr-8 text-[12.5px] font-semibold text-ink outline-none transition-colors hover:border-[rgb(var(--accent)/0.35)]"
          >
            <option value="desc">{t("library.sortNewest")}</option>
            <option value="asc">{t("library.sortOldest")}</option>
          </select>
          <ChevronDown size={14} aria-hidden className="pointer-events-none absolute right-2.5 text-faint" />
        </label>

        <button
          type="button"
          onClick={() => setFiltersOpen(true)}
          title={t("library.filters")}
          aria-label={t("library.filters")}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-sunken/60 text-muted transition-colors duration-200 hover:text-ink"
        >
          <SlidersHorizontal size={15} aria-hidden />
        </button>
      </div>

      {/* BULK ACTIONS appear with the selection and take no room without it. */}
      {picked.size > 0 && (
        <div className="animate-fade mb-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={downloadSelected} disabled={busy}
            className={cn("cta inline-flex h-9 items-center gap-2 rounded-xl px-3.5 text-[12.5px] font-semibold", busy && "opacity-60")}>
            {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Download size={14} aria-hidden />}
            {t("library.zip", { n: picked.size })}
          </button>
          <button type="button" onClick={removeSelected} disabled={busy}
            className="inline-flex h-9 items-center gap-2 rounded-xl border border-[rgb(var(--danger)/0.4)] bg-[rgb(var(--danger)/0.10)] px-3.5 text-[12.5px] font-semibold text-danger transition-colors hover:bg-[rgb(var(--danger)/0.16)]">
            <Trash2 size={14} aria-hidden />
            {t("library.deleteMany", { n: picked.size })}
          </button>
        </div>
      )}

      {/* THE GRID — mixed shapes, packed.
          Tiles are no longer squares: each one is painted at the ratio its
          file was actually generated at, and `useRatioGrid` gives each a row
          span so the tile below starts where this one ends instead of where
          the tallest one in the row ends. `tile` — the density slider — is
          still the MINIMUM column width and still the only thing that
          decides how many columns there are; it does not touch any tile's
          shape. Two columns are pinned on a phone, as before. */}
      {!tilesInGrid && <InflightRow tiles={tiles} onSettled={settle} />}
      {empty && !(tilesInGrid && tiles.length > 0) ? (
        <EmptyShelf shelf={shelf} favOnly={favOnly} t={t} />
      ) : view === "grid" ? (
        <div style={grid.style} data-library-grid className="gallery-justified">
          {tilesInGrid && tiles.map((tile) => (
            <div key={`inflight-${tile.id}`} style={grid.itemStyle(tileAspect(tile))} className="min-w-0">
              <InflightTileView tile={tile} aspect={tileAspect(tile)} onSettled={settle} />
            </div>
          ))}
          {items.map((item) => (
            <Tile
              key={item.assetId}
              item={item}
              style={grid.itemStyle(assetAspect(item))}
              picked={picked.has(item.assetId)}
              selecting={picked.size > 0}
              onPick={() => togglePick(item.assetId)}
              onOpen={() => setPreview(item)}
              onFavorite={() => toggleFavorite(item)}
              onDownload={() => void downloadOne(item)}
              onUnlock={() => trialUnlock.start(item, "library")}
              t={t}
            />
          ))}
          {/* The placeholders cannot know what shape is coming, so they take
              the shape of what is already on the shelf — the last item's
              ratio, which for a shelf of one session is exactly right and
              for a mixed one is at least not a square by default. */}
          {loading && Array.from({ length: 8 }, (_, i) => (
            <div key={`sk-${i}`} style={grid.itemStyle(pendingAspect)}>
              <div className="skeleton h-full w-full rounded-xl" />
            </div>
          ))}
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
          {items.map((item) => (
            <Row
              key={item.assetId}
              item={item}
              picked={picked.has(item.assetId)}
              onPick={() => togglePick(item.assetId)}
              onOpen={() => setPreview(item)}
              onFavorite={() => toggleFavorite(item)}
              onUnlock={() => trialUnlock.start(item, "library")}
              when={fmt.format(new Date(item.createdAt))}
              t={t}
            />
          ))}
        </ul>
      )}

      {/* PAGINATION — Previous · page number · Next, and the range on screen. */}
      {(page > 0 || cursor) && items.length > 0 ? (
        <nav aria-label={t("library.pagination")} data-library-pagination
          className="mt-5 flex flex-wrap items-center justify-center gap-2 sm:gap-3">
          <button type="button" onClick={() => goTo(page - 1)} disabled={page === 0 || loading}
            className="plate inline-flex h-10 items-center gap-1.5 rounded-xl px-3 text-[13px] font-semibold text-muted transition-colors hover:text-ink disabled:opacity-40">
            <ChevronLeft size={15} aria-hidden />{t("library.prevPage")}
          </button>
          <span className="inline-flex h-10 min-w-10 items-center justify-center rounded-xl border border-line px-3 text-[13px] font-semibold tabular-nums text-ink"
            aria-current="page" data-library-page={page + 1}>
            {loading ? <Loader2 size={14} className="animate-spin" aria-hidden /> : page + 1}
          </span>
          <button type="button" onClick={() => goTo(page + 1)} disabled={!cursor || loading}
            className="plate inline-flex h-10 items-center gap-1.5 rounded-xl px-3 text-[13px] font-semibold text-muted transition-colors hover:text-ink disabled:opacity-40">
            {t("library.nextPage")}<ChevronRight size={15} aria-hidden />
          </button>
          <span className="w-full text-center text-[12px] text-faint tabular-nums sm:w-auto">
            {t("library.pageRange", { from: page * pageSize + 1, to: page * pageSize + generationCount })}
          </span>
        </nav>
      ) : items.length > 0 ? (
        <p className="mt-5 text-center text-[12px] text-faint">{t("library.endOfList")}</p>
      ) : null}

      {filtersOpen && (
        <FilterSheet
          t={t}
          order={order}
          favOnly={favOnly}
          favCount={favCount}
          onOrder={setOrder}
          onFav={setFavOnly}
          onClose={() => setFiltersOpen(false)}
        />
      )}

      {/* ONE DETAILS VIEW FOR THE WHOLE PRODUCT. The library used to open a
          bare lightbox of its own while the generator opened the real thing —
          two answers to "show me this image", and the poorer one on the page
          named after the collection. This is the same component, handed the
          shelf the customer is looking at, so arrows walk the grid they came
          from.

          `canRegenerate` is false here and that is deliberate: a retake needs
          the model catalogue, a price and the regeneration modal, all of
          which live in the generator. A button that cannot do its job is
          worse than no button. */}
      {preview && (() => {
        const idx = items.findIndex((i) => i.assetId === preview.assetId);
        return idx < 0 ? null : (
          <ImageDetails
            items={items}
            index={idx}
            onIndex={(i) => items[i] && setPreview(items[i])}
            onClose={() => setPreview(null)}
            canRegenerate={false}
            onRegenerate={() => { /* not offered from the library — see above */ }}
            // The details view speaks the generator's narrower item type, so
            // each callback resolves back to the library's own row before
            // acting on it. Same asset, the shape this component owns.
            onFavorite={(g) => { const full = items.find((i) => i.assetId === g.assetId); if (full) void toggleFavorite(full); }}
            onDelete={(g) => { const full = items.find((i) => i.assetId === g.assetId); if (full) void removeOne(full); }}
            onNote={(item, note) => {
              const apply = (list: GalleryItem[]) =>
                list.map((i) => (i.generationId === item.generationId ? { ...i, note } : i));
              setItems(apply);
              patchLibrary(apply);
              setPreview((p) => (p ? { ...p, note } : p));
            }}
            onUnlock={(g) => { const full = items.find((i) => i.assetId === g.assetId); trialUnlock.start(full ?? g, "lightbox"); }}
          />
        );
      })()}

      {trialUnlock.dialog}
      {trialBulk.dialog}
    </div>
  );
}

/* ── pieces ──────────────────────────────────────────────────────────────── */

type T = (k: string, v?: Record<string, string | number>) => string;

/** The bar's switches: one shape for both, so the row reads as one control
 *  strip rather than as a collection of buttons that happen to be adjacent. */
function Segmented({ options, value, onChange, compact = false }: {
  options: { key: string; label: string; icon: typeof ImageIcon; iconOnly?: boolean }[];
  value: string;
  onChange: (v: string) => void;
  compact?: boolean;
}) {
  return (
    <div className={cn("inline-flex items-center gap-1 rounded-xl border border-line bg-sunken/60 p-1", compact && "shrink-0")}>
      {options.map((o) => {
        const on = o.key === value;
        const Icon = o.icon;
        return (
          <button
            key={o.key}
            type="button"
            onClick={() => onChange(o.key)}
            aria-pressed={on}
            title={o.label}
            aria-label={o.iconOnly ? o.label : undefined}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-lg text-[12.5px] font-semibold transition-colors duration-200",
              o.iconOnly ? "w-8 justify-center" : "px-2.5 sm:px-3",
              on
                ? "bg-[rgb(var(--accent)/0.16)] text-ink ring-1 ring-[rgb(var(--accent)/0.42)]"
                : "text-muted hover:text-ink",
            )}
          >
            <Icon size={14} aria-hidden />
            {!o.iconOnly && <span className="hidden min-[400px]:inline">{o.label}</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * ONE TILE. Checkbox top-left, heart top-right, duration bottom-left on a
 * video, and — where there is a pointer — a vertical rail of actions that
 * appears on hover. Nothing is written across the picture: a library of
 * captions is a file listing, and this is meant to be looked at.
 */
function Tile({ item, picked, selecting, style, onPick, onOpen, onFavorite, onDownload, onUnlock, t }: {
  item: GalleryItem;
  picked: boolean;
  /** Something is ticked: every tile shows its checkbox (Ulubione V2, B7). */
  selecting: boolean;
  /** The grid's row span and gutter for this tile. */
  style?: React.CSSProperties;
  onPick: () => void;
  onOpen: () => void;
  onFavorite: () => void;
  onDownload: () => void;
  /** "Usuń znak wodny" — the chip shows only on a locked trial image. */
  onUnlock: () => void;
  t: T;
}) {
  // THE BOX IS THE FILE'S OWN SHAPE. `aspect-ratio` rather than a computed
  // pixel height, so the browser derives it from the column the grid actually
  // gave us — the span above only reserves the room. It is set BEFORE the
  // picture loads, which is what keeps the grid still while thumbnails arrive.
  const aspect = assetAspect(item);
  return (
    <div
      style={style}
      // The outer element carries the span; the inner one carries the shape.
      // Two elements because a grid item cannot both span rows and be sized
      // by `aspect-ratio`.
      data-tile-aspect={aspectCss(aspect)}
    >
    <div
      style={{ aspectRatio: aspectCss(aspect) }}
      className={cn(
        // `w-full` and NOT `h-full`: the height must come from the aspect
        // ratio, and a full height would take it from the wrapper's span
        // instead — which is the rounded reservation, not the true shape.
        "group relative w-full overflow-hidden rounded-xl border bg-raised transition-all duration-200",
        picked
          ? "border-[rgb(var(--accent)/0.75)] ring-2 ring-[rgb(var(--accent)/0.35)]"
          : "border-[rgb(var(--line)/0.16)] hover:border-[rgb(var(--accent)/0.35)]",
      )}
    >
      <button type="button" onClick={onOpen} aria-label={t("library.open")} className="absolute inset-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.thumbUrl}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
        />
      </button>

      {/* The liked tile's red ring — an inset shadow, so nothing moves. */}
      <FavoriteRing active={item.favorite} />

      {/* SELECT. On a phone always visible, as before — a touch screen has no
          hover to reveal it. With a pointer it appears on hover or focus,
          stays on a ticked tile, and once anything is ticked the whole grid
          shows its boxes (selection mode) until nothing is. */}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onPick(); }}
        role="checkbox"
        aria-checked={picked}
        aria-label={t("library.selectOn")}
        data-pick
        className={cn(
          "absolute left-2 top-2 z-[2] flex h-5 w-5 items-center justify-center rounded-[6px] border transition-[opacity,colors] duration-200",
          picked
            ? "border-accent bg-accent text-white"
            : "border-white/60 bg-black/35 text-transparent backdrop-blur-[2px] hover:border-white",
          !picked && !selecting && "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100",
        )}
      >
        <Check size={12} strokeWidth={3.2} aria-hidden />
      </button>

      <FavoriteButton active={item.favorite} onToggle={onFavorite} className="absolute right-1 top-1 z-[2]" />

      {item.assetType === "video" && (
        <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-[2px]">
          <Play size={9} aria-hidden fill="currentColor" />
          {formatDuration(item.durationSec)}
        </span>
      )}

      {/* The lock, bottom-right — the corner the tile leaves empty. Visible
          on touch too, unlike the hover rail. */}
      <TrialLockChip trial={item.trial} onUnlock={onUnlock} />

      {/* HOVER RAIL — pointer devices only. On touch the tile opens and the
          preview carries the same actions, which is one place instead of a
          rail that needs a long press to reach. */}
      <div className="pointer-events-none absolute right-2 top-12 hidden flex-col gap-1 opacity-0 transition-opacity duration-200 group-hover:pointer-events-auto group-hover:opacity-100 [@media(hover:hover)]:flex">
        <RailButton label={t("library.quickOpen")} onClick={onOpen}><Maximize2 size={13} /></RailButton>
        <RailButton label={t("common.download")} onClick={onDownload}><Download size={13} /></RailButton>
        <RailButton label={t("library.editAsset")} href="/tools"><Wrench size={13} /></RailButton>
      </div>
    </div>
    </div>
  );
}

function RailButton({ children, label, onClick, href }: {
  children: React.ReactNode; label: string; onClick?: () => void; href?: string;
}) {
  const cls = "flex h-7 w-7 items-center justify-center rounded-lg bg-black/55 text-white ring-1 ring-white/25 backdrop-blur-[2px] transition-colors duration-200 hover:bg-black/75";
  return href ? (
    <a href={href} title={label} aria-label={label} target={href.startsWith("/") ? undefined : "_blank"}
      rel="noreferrer noopener" className={cls} onClick={(e) => e.stopPropagation()}>
      {children}
    </a>
  ) : (
    <button type="button" title={label} aria-label={label} className={cls}
      onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
      {children}
    </button>
  );
}

/** The list view: the same items, one line each, for when the picture matters
 *  less than the date. */
function Row({ item, picked, onPick, onOpen, onFavorite, onUnlock, when, t }: {
  item: GalleryItem; picked: boolean; onPick: () => void; onOpen: () => void;
  onFavorite: () => void; onUnlock: () => void; when: string; t: T;
}) {
  const days = useTrialDays(item.trial);
  return (
    <li className={cn("flex items-center gap-3 px-2.5 py-2 transition-colors", picked ? "bg-[rgb(var(--accent)/0.08)]" : "hover:bg-raised/60")}>
      <button type="button" onClick={onPick} role="checkbox" aria-checked={picked}
        aria-label={t("library.selectOn")}
        className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-[6px] border transition-colors",
          picked ? "border-accent bg-accent text-white" : "border-line text-transparent hover:border-[rgb(var(--accent)/0.6)]")}>
        <Check size={12} strokeWidth={3.2} aria-hidden />
      </button>
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={item.thumbUrl} alt="" loading="lazy" decoding="async"
          className="h-11 w-11 shrink-0 rounded-lg bg-raised object-contain" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold text-ink">{item.product ?? item.model ?? "—"}</span>
          <span className="block truncate text-[11.5px] text-faint">
            {when}{days && <span className="text-accent"> · {days}</span>}
          </span>
        </span>
      </button>
      {item.assetType === "video" && (
        <span className="shrink-0 rounded-md bg-raised px-1.5 py-0.5 text-[10px] font-semibold text-muted">
          {formatDuration(item.durationSec)}
        </span>
      )}
      <TrialLockButton trial={item.trial} onUnlock={onUnlock} className="h-8 w-8" />
      <button type="button" onClick={onFavorite} aria-pressed={item.favorite}
        aria-label={item.favorite ? t("library.favRemove") : t("library.favAdd")}
        className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition-colors",
          item.favorite ? "text-favorite" : "text-faint hover:text-favorite")}>
        <Heart size={16} aria-hidden fill={item.favorite ? "currentColor" : "none"} />
      </button>
    </li>
  );
}

/** Sorting and the shelves that are not pictures, in a sheet — a phone gets a
 *  bottom sheet, a desktop the same panel centred. Built to grow: type, tool,
 *  model and date are rows waiting for a column to filter on. */
function FilterSheet({ t, order, favOnly, favCount, onOrder, onFav, onClose }: {
  t: T; order: Order; favOnly: boolean; favCount: number | null;
  onOrder: (v: Order) => void; onFav: (v: boolean) => void; onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={t("library.filters")}>
      <div className="scrim animate-fade absolute inset-0" onClick={onClose} />
      <div className="animate-sheet relative w-full max-w-md rounded-t-2xl border border-line bg-surface p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-e3 sm:rounded-2xl sm:pb-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">{t("library.filters")}</h2>
          <button type="button" onClick={onClose} aria-label={t("common.close")}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-muted transition-colors hover:bg-raised hover:text-ink">
            <X size={16} aria-hidden />
          </button>
        </div>

        <p className="overline mb-1.5">{t("library.sort")}</p>
        <div className="mb-4 grid grid-cols-2 gap-2">
          {([["desc", t("library.sortNewest")], ["asc", t("library.sortOldest")]] as const).map(([v, label]) => (
            <button key={v} type="button" onClick={() => onOrder(v as Order)}
              aria-pressed={order === v}
              className={cn("inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border text-[12.5px] font-semibold transition-colors",
                order === v ? "border-[rgb(var(--accent)/0.45)] bg-[rgb(var(--accent)/0.12)] text-ink" : "border-line text-muted hover:text-ink")}>
              <ArrowDownAZ size={14} aria-hidden />
              {label}
            </button>
          ))}
        </div>

        <button type="button" onClick={() => onFav(!favOnly)} aria-pressed={favOnly}
          className={cn("mb-4 flex h-11 w-full items-center gap-2.5 rounded-xl border px-3 text-[13px] font-semibold transition-colors",
            favOnly ? "border-favorite/45 bg-favorite/12 text-favorite" : "border-line text-muted hover:text-ink")}>
          <Heart size={15} aria-hidden fill={favOnly ? "currentColor" : "none"} />
          {t("library.onlyFavorites")}
          {favCount !== null && favCount > 0 && <span className="ml-auto tabular-nums">{favCount}</span>}
        </button>

        <p className="overline mb-1.5">{t("library.more")}</p>
        <div className="grid gap-2">
          <Link href="/library?tab=tools" onClick={onClose}
            className="flex h-11 items-center gap-2.5 rounded-xl border border-line px-3 text-[13px] font-semibold text-ink transition-colors hover:bg-raised">
            <Wrench size={15} aria-hidden className="text-muted" />
            {t("library.toolResults")}
          </Link>
          <Link href="/library?tab=history" onClick={onClose}
            className="flex h-11 items-center gap-2.5 rounded-xl border border-line px-3 text-[13px] font-semibold text-ink transition-colors hover:bg-raised">
            <List size={15} aria-hidden className="text-muted" />
            {t("library.history")}
          </Link>
        </div>

        <button type="button" onClick={onClose} className="cta mt-4 h-11 w-full rounded-xl text-[13px] font-semibold">
          {t("library.filtersApply")}
        </button>
      </div>
    </div>
  );
}

/** An empty shelf says which shelf is empty — "no results" three times over
 *  is the same sentence about three different situations. */
function EmptyShelf({ shelf, favOnly, t }: { shelf: Shelf; favOnly: boolean; t: T }) {
  const [title, body] = favOnly
    ? [t("library.emptyFavorites"), t("library.emptyFavoritesBody")]
    : shelf === "video"
      ? [t("library.emptyVideos"), t("library.emptyVideosBody")]
      : [t("library.emptyTitle"), t("library.emptyBody")];
  return (
    <div className="rounded-2xl border border-dashed border-line px-6 py-14 text-center">
      <p className="text-[15px] font-semibold text-ink">{title}</p>
      <p className="mx-auto mt-1.5 max-w-sm text-[13px] text-muted">{body}</p>
    </div>
  );
}

function formatDuration(sec: number | null): string {
  if (!sec || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
