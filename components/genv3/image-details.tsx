"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "@/lib/notify";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft, Calendar, ChevronDown, ChevronLeft, ChevronRight, Clock, Copy, Cpu, Crop, Download,
  Eraser, Expand, FileText, Heart, Link2, Loader2, Maximize2, Minus, MoreHorizontal, Plus, Ruler, Save, Scaling,
  Sparkles, Trash2, Wand2, X,
} from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { createClient } from "@/lib/supabase/client";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ShotRegenButton } from "@/components/genv3/grovshot-regen";
import { QuickRegenButton, type QuickRegen } from "@/components/genv3/quick-regen";
import type { GalleryItem } from "@/components/genv3/types";
import { ratioName } from "@/components/genv3/ratio-options";
import { fileNameFor, saveBlob } from "@/lib/save-image";
import { ZoomPan, ZOOM_MAX, ZOOM_MIN, stepZoom } from "@/components/genv3/zoom-pan";
import { ResultFeedback } from "@/components/genv3/result-feedback";
import { TrialMarkedHint, TrialNotice } from "@/components/trial-watermark/lock";
import { isMarked } from "@/components/trial-watermark/model";
import { FavoriteButton } from "@/components/media/favorite-button";
import { offerRetouched, type RetouchedPhoto } from "@/lib/thumbnail/reuse";
import { THUMBNAIL_PATH } from "@/lib/thumbnail/config";

/**
 * INFORMACJE O OBRAZIE — the premium image-details view.
 *
 * Desktop: image left (zoom, prev/next, filmstrip), metadata and actions
 * right. Phones get the same content as a full-screen sheet. Every action
 * here is real: the edit tiles run the existing tool pipeline on this very
 * file and save the result to the library; "Pobierz" hands over the exact
 * file the model produced, fetched into a blob so the browser saves it
 * without ever leaving GrovBase for the storage host. Unsupported operations
 * are visibly "Wkrótce" — never dead buttons pretending.
 *
 * The prompt shown is customer-safe by construction: the customer's OWN
 * prompt („Stwórz zdjęcie”) or nothing — then „Ujęcie zaprojektowane przez
 * GrovBase.”, with no copy and no expand. The server never sends an engine's
 * prompt or description here (lib/generation-prompt.ts).
 *
 * PHONES (< sm) get their own frame around the same content: a top bar
 * („← Wróć”, the format), a bar of actions stuck to the bottom (Ulubione,
 * Pobierz, Wygeneruj ponownie where the tool has it, „⋯” with Usuń / Kopiuj
 * obraz / Kopiuj URL) and a pull-down that closes the sheet — only from the
 * top of the sheet, only when the move is clearly downwards, never while
 * zoomed. Both bars clear the notch and the home indicator (safe areas).
 */
/** The preview's smart actions are on for this viewer? (the server's
 *  `preview_actions` switch — asked once per page, hidden until it answers). */
let actionsAnswer: Promise<boolean> | null = null;
function previewActionsEnabled(): Promise<boolean> {
  actionsAnswer ??= fetch("/api/preview/actions", { cache: "no-store" })
    .then((r) => r.json() as Promise<{ enabled?: boolean }>)
    .then((j) => j.enabled === true)
    .catch(() => false);
  return actionsAnswer;
}
export function ImageDetails({ items, index, onIndex, onClose, canRegenerate = true, onRegenerate, quickRegen, onFavorite, onDelete, onNote, onUnlock }: {
  items: GalleryItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** False where no engine can serve a retake — the button is then absent. */
  canRegenerate?: boolean;
  /** Opens the CORRECTION editor (description / marks / another model). */
  onRegenerate: (item: GalleryItem) => void;
  /** The plain two-step retake ("Wygeneruj ponownie · N kr." → "Potwierdź").
   *  Without it there is no plain retake here (the library). */
  quickRegen?: QuickRegen;
  onFavorite: (item: GalleryItem) => void;
  onDelete: (item: GalleryItem) => void;
  onNote: (item: GalleryItem, note: string) => void;
  /** "Usuń znak wodny" for a locked trial image. Absent = the plate shows no CTA. */
  onUnlock?: (item: GalleryItem) => void;
}) {
  const { t, locale } = useI18n();
  const item = items[index];
  // A WATERMARKED FILE IS NEVER HANDED TO A MODEL (R5). Upscaling, cutting
  // out or extending it would bake the mark into a new file — and charge for
  // it. The tiles stay where they are, switched off, with the reason and,
  // while the clean original exists, the way to get it.
  const marked = isMarked(item.trial);
  const unlock = onUnlock ? () => onUnlock(item) : undefined;
  /** The workspace may not run paid tools at all (a trial account): say so
   *  under the tiles and point at the plans, instead of a bare failure. */
  const [toolsNeedPlan, setToolsNeedPlan] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [fullscreen, setFullscreen] = useState(false);
  const [note, setNote] = useState(item.note ?? "");
  const [savingNote, setSavingNote] = useState(false);
  const [toolBusy, setToolBusy] = useState<string | null>(null);
  const [expandPick, setExpandPick] = useState(false);
  const noteDirty = note.trim() !== (item.note ?? "").trim();
  const [actionsOn, setActionsOn] = useState(false);
  useEffect(() => { let alive = true; void previewActionsEnabled().then((on) => { if (alive) setActionsOn(on); }); return () => { alive = false; }; }, []);
  /** The phone's „⋯” menu. */
  const [moreOpen, setMoreOpen] = useState(false);
  /** The bottom bar's retake cell: GrovShot's own, or the plain two-step one. */
  const hasRegen = Boolean(item?.grovshot) || (canRegenerate && Boolean(quickRegen));
  useEffect(() => { setMoreOpen(false); }, [item.assetId]);

  // THIS PREFETCH WENT WITH "PRZED / PO". It existed to have the job's first
  // reference photo signed and ready for the comparison; the reference strip
  // lower down asks for the same (deduped, cached) sources on its own, so
  // nothing else lost anything when the comparison went.

  // Reset per-image state when navigating — zoom included, so the next
  // picture never opens at 300% and shoved off screen. The pan resets with
  // it, inside ZoomPan, which watches the same two things.
  useEffect(() => { setZoom(100); setNote(item.note ?? ""); setExpandPick(false); }, [item.assetId, item.note]);

  // ESC + arrows; body scroll lock.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing in the note (or any field) must never navigate away or close
      // the modal mid-draft — Escape merely leaves the field.
      const el = e.target as HTMLElement | null;
      const editing = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || !!el?.isContentEditable;
      if (e.key === "Escape") {
        if (editing) { el?.blur(); return; }
        if (fullscreen) setFullscreen(false); else onClose();
      }
      if (editing) return;
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < items.length - 1) onIndex(index + 1);
      // Ulubione V2: F likes / un-likes the picture on screen — only here,
      // never while typing (handled above), never with a modifier.
      if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat) {
        const current = items[index];
        if (current) { e.preventDefault(); onFavorite(current); }
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose, onIndex, onFavorite, index, items, fullscreen]);

  // A GrovBase tool (Retusz, Miniaturka): the customer bought the tool's
  // result, so the tool is named — never the provider's model behind it.
  const isTool = item.operation === "image_retouch" || item.operation === "ecommerce_thumbnail";
  const dims = item.width && item.height ? `${item.width} × ${item.height}` : null;
  const created = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Warsaw" })
    .format(new Date(item.createdAt)), [item.createdAt, locale]);

  /** The storage object's extension, for the rare answer with no
   *  Content-Type. Only ever a FALLBACK — the bytes decide, not the name. */
  function mimeFromPath(path: string): string {
    const ext = (path.split(".").pop() ?? "").toLowerCase();
    if (ext === "png") return "image/png";
    if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
    if (ext === "webp") return "image/webp";
    if (ext === "avif") return "image/avif";
    if (ext === "gif") return "image/gif";
    if (ext === "tiff" || ext === "tif") return "image/tiff";
    return "image/png";
  }

  const fetchBlob = useCallback(async (): Promise<Blob | null> => {
    try {
      const res = await fetch(item.url);
      return res.ok ? await res.blob() : null;
    } catch { return null; }
  }, [item.url]);

  /** Copies text; says "copied" only when the browser really took it. */
  async function copyText(text: string, okKey: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t(okKey));
    } catch { toast.error(t("genv3.copyFailed")); }
  }
  async function copyPrompt() {
    // Only ever the customer's own words: the server sends nothing else.
    if (!item.prompt || item.origin !== "custom") return;
    await copyText(item.prompt, "genv3.copied");
  }
  async function copyId() { await copyText(item.assetId, "genv3.copied"); }
  async function copyUrl() { await copyText(item.url, "genv3.copiedUrl"); }
  async function copyNote() {
    if (!note.trim()) return;
    await copyText(note.trim(), "genv3.copied");
  }
  async function copyImage() {
    const blob = await fetchBlob();
    if (!blob) { toast.error(t("common.error")); return; }
    try {
      // Clipboard accepts PNG only — convert through a canvas when needed.
      const png = blob.type === "image/png" ? blob : await toPng(blob);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      toast.success(t("genv3.copiedImage"));
    } catch { toast.error(t("genv3.copyImageFailed")); }
  }

  /**
   * ONE CLICK, THE FILE THAT WAS GENERATED.
   *
   * This used to open a menu of formats — JPG, PNG, WEBP, TIFF, "original" —
   * and every branch but the last ran the image back through the format tool
   * on the server. So "Pobierz" meant a round trip, a re-encode and a new file
   * that was not the thing the model produced, chosen from a list nobody asked
   * for. Now the button is a button: fetch the asset's own bytes and hand them
   * over, whatever they are. A PNG saves as a PNG, a WEBP as a WEBP.
   *
   * `item.url` is the ORIGINAL — the projection signs the derivatives
   * separately as `thumbUrl` and `previewUrl`, and neither is used here — and
   * `saveBlob` is the one save path in the product: the native share sheet on
   * a phone, an anchor everywhere else, and never a redirect to the storage
   * host. A dismissed share sheet is a decision, not a failure, so it says
   * nothing.
   */
  async function downloadOriginal() {
    if (toolBusy) return;
    setToolBusy("download");
    try {
      const blob = await fetchBlob();
      if (!blob) { toast.error(t("genv3.downloadFailed")); return; }
      // The storage object's own Content-Type, with the path's extension as
      // the fallback for a bucket that answered with nothing useful.
      const mime = blob.type || mimeFromPath(item.path);
      await saveBlob(blob, fileNameFor(item.product ?? item.model, mime));
    } catch { toast.error(t("genv3.downloadFailed")); }
    finally { setToolBusy(null); }
  }

  /** Run one real tool on this image and save the result to the library. */
  async function runTool(slug: "remove_bg" | "upscale" | "expand", settings: Record<string, unknown>) {
    if (toolBusy || marked) return;
    setToolBusy(slug);
    try {
      const blob = await fetchBlob();
      if (!blob) { toast.error(t("common.error")); return; }
      const fd = new FormData();
      fd.set("tool", slug);
      fd.set("file", new File([blob], "image", { type: blob.type || "image/png" }));
      fd.set("settings", JSON.stringify(settings));
      fd.set("origin", "preview");
      const res = await fetch("/api/tools/run", { method: "POST", body: fd });
      if (!res.ok) {
        const json = await res.json().catch(() => null) as { error?: string } | null;
        const code = json?.error;
        if (code === "trial_tool_unavailable") setToolsNeedPlan(true);
        toast.error(code === "insufficient_credits" ? t("studio.err.insufficient_credits")
          : code === "trial_tool_unavailable" ? t("studio.err.trial_tool_unavailable")
            : code === "trial_check_failed" ? t("studio.err.trial_check_failed")
              : t("genv3.toolFailed"));
        return;
      }
      const out = await res.blob();
      const metaRaw = res.headers.get("X-Tool-Meta");
      let credits = 0;
      try { credits = metaRaw ? (JSON.parse(atob(metaRaw)) as { credits?: number }).credits ?? 0 : 0; } catch { /* label only */ }
      const save = new FormData();
      save.set("tool", slug);
      save.set("file", new File([out], "result", { type: out.type || "image/png" }));
      save.set("origin", "preview");
      // THE RUN IS ALREADY CHARGED AND ITS BYTES LIVE ONLY IN THAT RESPONSE.
      // This save is the only thing that persists them, so an unread answer
      // meant a seller was billed, told "Gotowe · N kredytów", and given
      // nothing that exists anywhere afterwards. Same shape the editor's own
      // save already uses.
      //
      // Not retried on purpose: /api/tools/save mints a fresh id per call with
      // upsert disabled, so a retry after a lost response writes a second
      // object and a second row — the same "cannot tell my own lost response
      // from a completed one" trap the ledger reconciler exists to avoid.
      const saveRes = await fetch("/api/tools/save", { method: "POST", body: save });
      const saveJson = await saveRes.json().catch(() => ({ ok: false })) as { ok?: boolean };
      if (!saveRes.ok || !saveJson.ok) { toast.error(t("tools.saveFailed")); return; }
      toast.success(credits > 0 ? t("genv3.toolDoneCredits", { n: credits }) : t("genv3.toolDone"));
    } catch {
      toast.error(t("genv3.toolFailed"));
    } finally { setToolBusy(null); }
  }

  /*
    PULL DOWN TO CLOSE (phones). Taken only from the very top of the sheet,
    only for a move that is clearly downwards (more than 1.5× its sideways
    part — a sideways swipe, a scroll back up or a pinch never counts), never
    while the picture is zoomed (the pan owns the finger then), never from a
    field or the „⋯” menu. Past 110px the sheet closes; short of it, it slides
    back. The sheet's overscroll is contained, so the browser's own
    pull-to-refresh never fires instead.
  */
  const sheetRef = useRef<HTMLDivElement>(null);
  const pull = useRef<{ x: number; y: number; dy: number; on: boolean } | null>(null);
  const phone = () => typeof window !== "undefined" && window.matchMedia("(max-width: 639.98px)").matches;
  const onSheetTouchStart = (e: React.TouchEvent) => {
    const el = sheetRef.current;
    const target = e.target as HTMLElement | null;
    if (!el || !phone() || zoom > 100 || fullscreen || moreOpen || e.touches.length !== 1 || el.scrollTop > 0) { pull.current = null; return; }
    if (target?.closest("textarea, input, select, [data-no-pull]")) { pull.current = null; return; }
    pull.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, dy: 0, on: false };
  };
  const onSheetTouchMove = (e: React.TouchEvent) => {
    const p = pull.current;
    const el = sheetRef.current;
    if (!p || !el) return;
    const dx = e.touches[0].clientX - p.x;
    const dy = e.touches[0].clientY - p.y;
    if (!p.on) {
      if (dy > 12 && dy > Math.abs(dx) * 1.5 && el.scrollTop <= 0) p.on = true;
      else if (Math.abs(dx) > 12 || dy < -8) { pull.current = null; return; }
      else return;
    }
    p.dy = Math.max(0, dy);
    el.style.transition = "none";
    el.style.transform = `translateY(${p.dy}px)`;
  };
  const onSheetTouchEnd = () => {
    const p = pull.current;
    const el = sheetRef.current;
    pull.current = null;
    if (!p?.on || !el) return;
    el.style.transition = "transform 180ms ease";
    if (p.dy > 110) { el.style.transform = "translateY(100%)"; window.setTimeout(onClose, 150); return; }
    el.style.transform = "";
  };

  async function saveNote() {
    setSavingNote(true);
    const { error } = await createClient().rpc("set_generation_note", {
      gen_id: item.generationId, note: note.trim(),
    });
    setSavingNote(false);
    if (error) { toast.error(t("common.error")); return; }
    onNote(item, note.trim());
    toast.success(t("genv3.noteSaved"));
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={t("genv3.detailsTitle")}
      className="fixed inset-0 z-[60] flex items-stretch justify-center sm:items-center sm:p-4">
      <button type="button" aria-label={t("common.close")} onClick={onClose}
        className="scrim absolute inset-0 cursor-default backdrop-blur-[10px]" />
      {/* The work surface, not a dialog squeezed into a corner: the viewport
          minus a 24px frame, out to 1920.

          The picture is the subject, so the PANEL takes a fixed, comfortable
          width (380–440) and every remaining pixel goes to the image. That is
          what stops a wide monitor from padding the sidebar instead of
          enlarging the photo — at 2560 the image gets ~1450px rather than the
          ~1130 a proportional split would have handed it. */}
      <div data-details-modal ref={sheetRef}
        onTouchStart={onSheetTouchStart} onTouchMove={onSheetTouchMove} onTouchEnd={onSheetTouchEnd} onTouchCancel={onSheetTouchEnd}
        className="overlay animate-pop relative flex h-full w-full min-w-0 flex-col overflow-y-auto overscroll-y-contain rounded-none sm:h-auto sm:max-h-[calc(100dvh-3rem)] sm:w-[calc(100vw-3rem)] sm:max-w-[1920px] sm:rounded-2xl lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(380px,400px)] lg:overflow-hidden xl:grid-cols-[minmax(0,1fr)_440px]">
        {/* PHONE: the way back and the format, clear of the notch. */}
        <div data-details-topbar
          className="sticky top-0 z-30 flex items-center justify-between gap-2 bg-[rgb(var(--surface)/0.92)] px-2 pb-1.5 pt-[max(0.5rem,env(safe-area-inset-top))] backdrop-blur sm:hidden">
          <button type="button" onClick={onClose} data-details-back
            className="flex min-h-[44px] items-center gap-1.5 rounded-xl px-2.5 text-[14px] font-semibold text-ink active:bg-raised">
            <ArrowLeft size={18} aria-hidden />{t("genv3.back")}
          </button>
          {item.ratio && (
            <span data-details-ratio className="rounded-lg bg-sunken px-2.5 py-1 text-[12px] font-bold tabular-nums text-ink">{item.ratio}</span>
          )}
        </div>
        {/* DESKTOP / TABLET: closing is the window's own corner — not beside
            the source photos, where it read as "delete this photo". */}
        <button type="button" onClick={onClose} data-details-close aria-label={t("genv3.closeEsc")} title={t("genv3.closeEsc")}
          className="absolute right-3 top-3 z-30 hidden h-9 w-9 items-center justify-center rounded-full border border-line bg-[rgb(var(--surface)/0.92)] text-ink shadow-sm backdrop-blur transition-colors hover:bg-raised sm:flex">
          <X size={18} aria-hidden />
        </button>
        {/* ── IMAGE SIDE ─────────────────────────────────────────────────── */}
        <div className="flex min-w-0 flex-col bg-sunken/60 p-3 sm:p-4 lg:max-h-[calc(100dvh-3rem)]">
          <div className="relative flex min-h-[46dvh] flex-1 items-center justify-center overflow-hidden rounded-2xl bg-[rgb(var(--bg))] lg:min-h-0">
            {item.ratio && (
              <span className="absolute left-2.5 top-2.5 z-10 hidden rounded-lg bg-black/55 px-2 py-1 text-[11px] font-bold text-white backdrop-blur sm:inline-block">{item.ratio}</span>
            )}
            <div className="absolute right-2.5 top-2.5 z-10 hidden gap-1.5 sm:top-12 sm:flex lg:top-2.5">
              {/* Ulubione V2: the larger, labelled heart (shortcut F). */}
              <FavoriteButton variant="wide" active={item.favorite} onToggle={() => onFavorite(item)} />
              <button type="button" aria-label={t("common.delete")} onClick={() => onDelete(item)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition-colors hover:bg-black/75">
                <Trash2 size={14} aria-hidden />
              </button>
            </div>
            {index > 0 && (
              <button type="button" aria-label={t("genv3.prev")} onClick={() => onIndex(index - 1)}
                className="absolute left-2.5 top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition-colors hover:bg-black/75">
                <ChevronLeft size={17} aria-hidden />
              </button>
            )}
            {index < items.length - 1 && (
              <button type="button" aria-label={t("genv3.next")} onClick={() => onIndex(index + 1)}
                className="absolute right-2.5 top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition-colors hover:bg-black/75">
                <ChevronRight size={17} aria-hidden />
              </button>
            )}
            {/* ZOOM AND PAN. This used to be an `overflow-auto` box holding a
                percentage-sized wrapper: it magnified, but reaching a corner
                at 200% meant hunting for a scrollbar, and on a phone it meant
                nothing at all. Now the picture is transformed inside a clipped
                viewport and dragged with the pointer — see zoom-pan.tsx. */}
            <div className="h-full max-h-[64dvh] w-full lg:max-h-none">
              <ZoomPan src={item.url} alt={item.product ?? ""} zoom={zoom} />
            </div>
            <div data-zoom-bar className="absolute bottom-2.5 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/55 px-1.5 py-1 backdrop-blur">
              <button type="button" aria-label={t("genv3.zoomOut")} disabled={zoom <= ZOOM_MIN}
                onClick={() => setZoom((z) => stepZoom(z, -1))}
                className="flex h-7 w-7 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-40">
                <Minus size={13} aria-hidden />
              </button>
              <span className="w-12 text-center text-[11.5px] font-bold tabular-nums text-white">{zoom}%</span>
              <button type="button" aria-label={t("genv3.zoomIn")} disabled={zoom >= ZOOM_MAX}
                onClick={() => setZoom((z) => stepZoom(z, 1))}
                className="flex h-7 w-7 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 disabled:opacity-40">
                <Plus size={13} aria-hidden />
              </button>
              <span aria-hidden className="mx-0.5 h-4 w-px bg-white/25" />
              {/* NO "PRZED / PO" HERE ANY MORE. The comparison belonged to a
                  tool's own workbench, not to the viewer for a finished file:
                  in this modal it turned the one thing the screen is for —
                  looking at the picture — into a mode you could be stuck in.
                  The tools' own before/after and the CMS widget are untouched;
                  this modal's copy was local to this file. */}
              <button type="button" aria-label={t("genv3.fullImage")}
                // Fitting the whole image means starting from the top: back to
                // 100%, centred, and then the overlay.
                onClick={() => { setZoom(100); setFullscreen(true); }}
                className="flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-white/15">
                <Maximize2 size={13} aria-hidden />
                <span className="hidden sm:inline">{t("genv3.fullImage")}</span>
              </button>
            </div>
          </div>

          {/* NO FILMSTRIP, NO SECOND PREV/NEXT ROW. The reference keeps the
              image side to the picture and its zoom bar, and the batch is
              still walkable: the chevrons over the image and the ← → keys do
              the same job without a second strip of thumbnails competing with
              the reference photos at the top of the panel. */}
        </div>

        {/* ── INFO SIDE ──────────────────────────────────────────────────── */}
        <div className="thin-scroll min-w-0 space-y-5 p-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:p-5 sm:pb-[max(1.25rem,env(safe-area-inset-bottom))] lg:max-h-[calc(100dvh-4rem)] lg:overflow-y-auto lg:pt-14">
          {/* ZDJĘCIA REFERENCYJNE lead the panel: "what was this made from"
              is the first question a seller asks of their own image, and it
              used to sit below a wall of settings. Keyed by generation — the
              view stays mounted across prev/next, and a reused instance
              painted the previous image's thumbnails under the new one.

              THE KEY MUST BE UNIQUE AMONG THIS PANEL'S CHILDREN. Since the
              section stopped having a wrapper of its own (dfcd622) it is a
              sibling of ResultFeedback, which was keyed by the very same
              generation id. Two siblings with one key: on every prev/next
              React lost track of the old section and never removed it, so
              each new image ADDED a row of „Zdjęcia wejściowe” — the earlier
              images' references, other products' photos, frozen skeletons —
              under the new one. Each keyed child here carries its own prefix
              (scripts/preview-sources-tests.ts walks the real view). */}
          <SourcesSection key={`sources-${item.generationId}`} item={item} />

          {/* MINIATURKA made with Packshot AI: the photos after the retouch,
              ready to go into a new Miniaturka without paying for it again. */}
          {item.operation === "ecommerce_thumbnail" && (
            <RetouchedSection key={`r-${item.generationId}`} item={item} onClose={onClose} />
          )}

          <PromptBox text={item.prompt} onCopy={copyPrompt} />

          {/* THE FACTS, AS A GRID OF TILES — no "Informacje" heading, because
              a seller looking at "Model AI / GPT Image 2" does not need to be
              told it is information. Each fact is its own cell: an icon, what
              it is, what it says. Entries are built as a list and filtered, so
              a missing figure leaves no empty tile and nothing is invented to
              fill one. */}
          <div data-details-settings className="grid grid-cols-2 gap-2">
            {([
              // A tool's engine is GrovBase's business: the customer bought
              // "Retusz zdjęć", and the provider stays in the cost log.
              isTool
                ? { icon: Wand2, label: t("genv3.metaOrigin"), value: item.operation === "ecommerce_thumbnail" ? t("wf.ecommerce.thumbnail.name") : t("retouch.title") }
                : { icon: Cpu, label: t("genv3.metaModel"), value: item.model },
              { icon: Crop, label: t("genv3.metaFormat"), value: item.ratio ? ratioName(t, item.ratio) : null },
              { icon: Scaling, label: t("genv3.resolution"), value: item.resolution },
              { icon: Ruler, label: t("genv3.metaPixels"), value: dims ? `${dims} px` : null },
              { icon: Calendar, label: t("genv3.metaDate"), value: created },
              // Straight from the job. Absent on anything rendered before the
              // figure was recorded — then the tile simply is not there.
              { icon: Clock, label: t("genv3.metaTime"),
                value: item.latencyMs != null ? t("genv3.secondsShort", { n: Math.max(1, Math.round(item.latencyMs / 1000)) }) : null },
            ] as { icon: typeof Cpu; label: string; value: string | null }[])
              .filter((f) => !!f.value)
              .map((f) => <InfoTile key={f.label} icon={f.icon} label={f.label} value={f.value!} />)}
          </div>

          <div>
            <details className="group/more">
              <summary data-details-more
                className="flex cursor-pointer list-none items-center gap-1 text-[11.5px] font-semibold text-faint transition-colors hover:text-accent">
                <ChevronDown size={12} aria-hidden className="transition-transform group-open/more:rotate-180" />
                {t("genv3.moreInfo")}
              </summary>
              <dl className="mt-2 space-y-2 text-[12.5px]">
                {!isTool && item.origin && (
                  <MetaRow label={t("genv3.metaOrigin")}
                    value={t(item.origin === "engine" ? "genv3.modeManaged" : "genv3.modeCustom")} />
                )}
                {/* The pixel size moved up into the grid; what stays here is
                    what the grid deliberately does not carry. */}
                {item.sessionType && (
                  <MetaRow label={t("genv3.metaSession")}
                    value={t(item.sessionType === "advertising" ? "genv3.sessionAd" : "genv3.sessionLife")} />
                )}
                {item.quality && <MetaRow label={t("genv3.quality")} value={qualityLabel(item.quality, t)} />}
                {item.quantity != null && <MetaRow label={t("genv3.countImages")} value={String(item.quantity)} />}
                {item.credits != null && (
                  <MetaRow label={t("genv3.metaCost")} value={t("genv3.creditsShort", { n: item.credits })} />
                )}
                <MetaRow label={t("genv3.metaId")} value={
                  <button type="button" onClick={copyId} title={item.assetId}
                    className="inline-flex items-center gap-1.5 font-semibold text-ink transition-colors hover:text-accent">
                    img_{item.assetId.slice(0, 8)}<Copy size={11} aria-hidden className="text-faint" />
                  </button>
                } />
              </dl>
            </details>
          </div>

          {/* FOUR EDIT TILES, no heading — real tools on this exact file. The
              fifth ("Popraw obraz (AI)") is gone: it had no backend, so it was
              a permanently disabled tile taking a row of the panel to say
              "Wkrótce". "Usuń wybrane" keeps its honest Wkrótce badge because
              the tile is in the reference; it is visibly unavailable, never a
              button that pretends to work. */}
          {actionsOn && <div data-preview-actions>
            <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
              <EditTile icon={Expand} busy={toolBusy === "expand"} disabled={marked} title={t("genv3.editFormat")} sub={t("genv3.editFormatSub")}
                onClick={() => setExpandPick(!expandPick)} />
              <EditTile icon={Scaling} busy={toolBusy === "upscale"} disabled={marked} title={t("genv3.editUpscale")} sub={t("genv3.editUpscaleSub")}
                onClick={() => runTool("upscale", { factor: 2 })} />
              <EditTile icon={Eraser} busy={toolBusy === "remove_bg"} disabled={marked} title={t("genv3.editRemoveBg")} sub={t("genv3.editRemoveBgSub")}
                onClick={() => runTool("remove_bg", { format: "png" })} />
              <EditTile icon={Wand2} disabled title={t("genv3.editElements")} sub={t("genv3.editElementsSub")} soonLabel={t("genv3.soon")} />
            </div>
            {expandPick && !marked && (
              <div className="animate-fade mt-2 flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-sunken/40 p-2">
                <span className="text-[11px] font-semibold text-faint">{t("genv3.editFormatPick")}</span>
                {["1:1", "4:5", "9:16", "16:9"].map((r) => (
                  <button key={r} type="button"
                    onClick={() => { setExpandPick(false); void runTool("expand", { ratio: r }); }}
                    // Border comes from a utility rather than `border-line` so
                    // the hover tint is not outranked by the workspace scope.
                    className="rounded-lg border border-[rgb(var(--hairline)/calc(var(--hairline-alpha)*2))] px-2.5 py-1.5 text-[12px] font-bold tabular-nums transition-colors hover:border-[rgb(var(--accent)/0.5)] hover:text-accent">
                    {r}
                  </button>
                ))}
              </div>
            )}
            {marked ? (
              <div className="mt-1.5">
                <TrialMarkedHint trial={item.trial} onUnlock={unlock} lockedKey="genv3.wm.editLocked" goneKey="genv3.wm.editGone" />
              </div>
            ) : toolsNeedPlan ? (
              <p data-tools-need-plan className="mt-1.5 text-[10.5px] leading-relaxed text-faint">
                {t("genv3.wm.toolsNeedPlan")}{" "}
                <Link href="/plan#plany" className="font-semibold text-accent transition-colors hover:text-accent-hover">{t("genv3.wm.seePlans")}</Link>
              </p>
            ) : (
              <p className="mt-1.5 text-[10.5px] leading-relaxed text-faint">{t("genv3.editNote")}</p>
            )}
          </div>}

          {/* NOTATKA — one line, no heading. The placeholder says what it is.
              The trailing button SAVES while there is something unsaved and
              COPIES once there is not, so the quick-copy the brief asks for
              never costs the seller an unsaved note. */}
          <div className="relative">
            <FileText size={14} aria-hidden className="pointer-events-none absolute left-3 top-3.5 text-faint" />
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={1}
              maxLength={2000}
              placeholder={t("genv3.notePh")}
              aria-label={t("genv3.noteTitle")}
              className="thin-scroll min-h-[46px] w-full resize-y rounded-xl border border-line bg-sunken/50 py-3 pl-9 pr-10 text-[12.5px] leading-relaxed text-ink outline-none transition-colors placeholder:text-faint focus:border-[rgb(var(--accent)/0.5)]"
            />
            <button type="button"
              aria-label={noteDirty ? t("genv3.noteSave") : t("genv3.copyNote")}
              title={noteDirty ? t("genv3.noteSave") : t("genv3.copyNote")}
              disabled={savingNote || (!noteDirty && !note.trim())}
              onClick={() => { if (noteDirty) void saveNote(); else void copyNote(); }}
              className={cn("absolute right-2 top-2.5 rounded-lg p-1.5 transition-colors",
                noteDirty ? "text-accent hover:bg-accent-soft/50" : "text-faint hover:bg-raised hover:text-ink disabled:hover:bg-transparent")}>
              {savingNote ? <Loader2 size={14} className="animate-spin" aria-hidden />
                : noteDirty ? <Save size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            </button>
          </div>

          {/* THE TRIAL PLATE — above AKCJE, full width, never a fourth plate
              in that row and never an edit tile. Nothing for an ordinary or
              unlocked image. */}
          <TrialNotice trial={item.trial} onUnlock={unlock} />

          {/* AKCJE — three of equal weight, no heading. */}
          <div className="hidden grid-cols-3 gap-2 sm:grid [&>*]:min-w-0">
            <button type="button" onClick={copyImage} title={t("genv3.copyImage")}
              className="plate flex h-11 items-center justify-center gap-1.5 rounded-xl px-2 text-[12px] font-semibold text-ink transition-colors hover:bg-raised">
              <Copy size={13} aria-hidden className="shrink-0 text-muted" />
              <span className="truncate">{t("genv3.copyImage")}</span>
            </button>
            <button type="button" onClick={copyUrl} data-copy-url title={t("genv3.copyUrl")}
              className="plate flex h-11 items-center justify-center gap-1.5 rounded-xl px-2 text-[12px] font-semibold text-ink transition-colors hover:bg-raised">
              <Link2 size={13} aria-hidden className="shrink-0 text-muted" />
              <span className="truncate">{t("genv3.copyUrl")}</span>
            </button>
            {/* No menu, no chevron: the same plate as its two neighbours. */}
            <button type="button" onClick={downloadOriginal}
              disabled={toolBusy === "download"} data-download-btn title={t("genv3.downloadImage")}
              className="plate flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-xl px-2 text-[12px] font-semibold text-ink transition-colors hover:bg-raised disabled:opacity-60">
              {toolBusy === "download" ? <Loader2 size={13} className="shrink-0 animate-spin" aria-hidden />
                : <Download size={13} aria-hidden className="shrink-0 text-muted" />}
              <span className="truncate">{t("genv3.downloadImage")}</span>
            </button>
          </div>

          {/* 👍 / 👎 — one vote per result, stored server-side; ranking only. */}
          {/* Not on Retusz or Miniaturka: each run is an independent task, ratings feed nothing. */}
          {item.generationId && item.operation !== "ecommerce_thumbnail" && item.operation !== "image_retouch" && <ResultFeedback key={`feedback-${item.generationId}`} generationId={item.generationId} />}

          {/* The one thing this panel exists to lead to, at full width. */}
          {/* GrovBase Shot: one more generation of THIS shot, priced on the button (two steps). */}
          <div className="hidden sm:block">
            {item.grovshot ? <ShotRegenButton item={item} compact={false} variant="cta" /> : canRegenerate && quickRegen && (
              <>
                <QuickRegenButton item={item} regen={quickRegen} variant="cta" />
                {/* The correction editor stays — reached on purpose, never by the plain retake. */}
                <button type="button" onClick={() => onRegenerate(item)} data-regen-edit
                  className="mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-xl text-[12.5px] font-semibold text-muted transition-colors hover:bg-raised hover:text-ink">
                  <Sparkles size={13} aria-hidden />{t("genv3.regenEdit")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* PHONE: the actions, stuck to the bottom, over the home indicator. */}
      <div data-details-bottombar data-no-pull
        className="fixed inset-x-0 bottom-0 z-[65] border-t border-line bg-[rgb(var(--surface)/0.96)] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur sm:hidden">
        {moreOpen && (
          <>
            <button type="button" aria-label={t("common.close")} onClick={() => setMoreOpen(false)} className="fixed inset-0 -z-10 cursor-default" />
            <div role="menu" data-details-more-menu
              className="absolute bottom-full right-2 mb-2 w-56 overflow-hidden rounded-2xl border border-line bg-surface p-1 shadow-xl">
              {!item.grovshot && canRegenerate && quickRegen && (
                <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onRegenerate(item); }} data-more-regen-edit
                  className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-[14px] font-semibold text-ink active:bg-raised">
                  <Sparkles size={16} aria-hidden /><span className="min-w-0 truncate">{t("genv3.regenEdit")}</span>
                </button>
              )}
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); onDelete(item); }}
                className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-[14px] font-semibold text-danger active:bg-raised">
                <Trash2 size={16} aria-hidden />{t("common.delete")}
              </button>
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); void copyImage(); }}
                className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-[14px] font-semibold text-ink active:bg-raised">
                <Copy size={16} aria-hidden />{t("genv3.copyImage")}
              </button>
              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); void copyUrl(); }}
                className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 text-[14px] font-semibold text-ink active:bg-raised">
                <Link2 size={16} aria-hidden />{t("genv3.copyUrl")}
              </button>
            </div>
          </>
        )}
        {/* FOUR EQUAL-HEIGHT CELLS (the retake one a little wider for its
            price), one line each, never wrapped; three when there is no retake. */}
        <div data-bar-grid className={cn("mx-auto grid w-full max-w-md items-stretch gap-1",
          hasRegen ? "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)]" : "grid-cols-3")}>
          <button type="button" onClick={() => onFavorite(item)} aria-pressed={item.favorite} data-bar-favorite
            className={cn("flex min-h-[48px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-semibold active:bg-raised",
              item.favorite ? "text-accent" : "text-ink")}>
            <Heart size={18} aria-hidden fill={item.favorite ? "currentColor" : "none"} />
            <span className="max-w-full truncate whitespace-nowrap">{t("genv3.favoriteShort")}</span>
          </button>
          <button type="button" onClick={downloadOriginal} disabled={toolBusy === "download"} data-bar-download
            className="flex min-h-[48px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-semibold text-ink active:bg-raised disabled:opacity-60">
            {toolBusy === "download" ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <Download size={18} aria-hidden />}
            <span className="max-w-full truncate whitespace-nowrap">{t("genv3.downloadShort")}</span>
          </button>
          {item.grovshot ? (
            <ShotRegenButton item={item} compact variant="bar" />
          ) : hasRegen && quickRegen ? (
            <QuickRegenButton item={item} regen={quickRegen} variant="bar" />
          ) : null}
          <button type="button" onClick={() => setMoreOpen((v) => !v)} aria-expanded={moreOpen} aria-haspopup="menu" aria-label={t("genv3.more")} data-bar-more
            className="flex min-h-[48px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-semibold text-ink active:bg-raised">
            <MoreHorizontal size={18} aria-hidden />
            <span className="max-w-full truncate whitespace-nowrap">{t("genv3.more")}</span>
          </button>
        </div>
      </div>

      {/* Simple in-app fullscreen viewer */}
      {fullscreen && (
        <button type="button" aria-label={t("common.close")} onClick={() => setFullscreen(false)}
          className="fixed inset-0 z-[80] flex cursor-zoom-out items-center justify-center bg-black/95 p-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={item.url} alt="" className="max-h-full max-w-full object-contain" />
        </button>
      )}
    </div>
  );
}

function qualityLabel(q: string, t: (key: string) => string): string {
  const key = q === "low" ? "genv3.qualityLow" : q === "high" ? "genv3.qualityHigh" : q === "medium" ? "genv3.qualityMedium" : null;
  return key ? t(key) : q;
}

/* ── Użyte zdjęcia ────────────────────────────────────────────────────── */

type Retouched = RetouchedPhoto & { thumbUrl: string };
type Sources = {
  references: string[]; inspirations: string[]; marked: string | null;
  /** Miniaturka with Packshot AI: its photos after the retouch. */
  retouched: Retouched[];
  /** False when the job predates reference bookkeeping and nothing could be
   *  recovered — "we did not record this" is not "there was nothing". */
  known: boolean;
};
/**
 * Signed once per generation — paging back and forth through the filmstrip
 * must not re-sign the same photos. The entries EXPIRE well before the URLs
 * they hold do (the endpoint signs for an hour): a tab left open for an
 * afternoon would otherwise serve dead links from cache and show broken
 * thumbnails with no way back except a reload.
 */
const SOURCES_TTL_MS = 45 * 60 * 1000;
const sourcesCache = new Map<string, { data: Sources; at: number }>();
/** Requests still on the wire, so arrowing away and straight back joins the
 *  pending call instead of signing the same photos a second time. */
const sourcesInFlight = new Map<string, Promise<Sources | null>>();

function cachedSources(generationId: string): Sources | undefined {
  const hit = sourcesCache.get(generationId);
  if (!hit) return undefined;
  if (Date.now() - hit.at > SOURCES_TTL_MS) { sourcesCache.delete(generationId); return undefined; }
  return hit.data;
}

function loadSources(generationId: string): Promise<Sources | null> {
  const pending = sourcesInFlight.get(generationId);
  if (pending) return pending;
  const request = fetch(`/api/generations/sources?generationId=${encodeURIComponent(generationId)}`, { cache: "no-store" })
    .then((res) => res.json() as Promise<{ ok: boolean } & Partial<Sources>>)
    .then((json) => {
      if (!json.ok) return null;
      const data: Sources = {
        references: json.references ?? [], inspirations: json.inspirations ?? [], marked: json.marked ?? null,
        known: json.known ?? false, retouched: Array.isArray(json.retouched) ? json.retouched : [],
      };
      // Cached even when the viewer has already moved on — the answer is
      // still right for that generation, and paging back must not re-sign.
      sourcesCache.set(generationId, { data, at: Date.now() });
      return data;
    })
    .catch(() => null)
    .finally(() => { sourcesInFlight.delete(generationId); });
  sourcesInFlight.set(generationId, request);
  return request;
}

/**
 * The product references, inspiration photos and marked-guidance copy this
 * generation was rendered with. Thumbnails are signed ON DEMAND when the
 * view opens (see /api/generations/sources) — the gallery page itself only
 * carries the counts. A job without any source says so plainly.
 */
function SourcesSection({ item }: { item: GalleryItem }) {
  const { t } = useI18n();
  const expected = item.referenceCount + item.inspirationCount;
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data?: Sources }>(() => {
    const cached = cachedSources(item.generationId);
    return cached ? { status: "ready", data: cached } : { status: "loading" };
  });
  const [lightbox, setLightbox] = useState<string | null>(null);

  // The enlarged reference owns Escape while it is open — otherwise the key
  // travels up to the details view and closes the whole thing, throwing the
  // seller out of the image they were only inspecting a source photo of.
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setLightbox(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lightbox]);

  // ALWAYS ASK THE SERVER. The gallery's counts come from the job's own
  // settings, and a job made before those settings existed reports zero —
  // which is exactly the row whose references have to be recovered through
  // its prompt session. Short-circuiting on the count printed "no reference
  // photos" over generations that plainly used them.
  useEffect(() => {
    let alive = true;
    const cached = cachedSources(item.generationId);
    if (cached) { setState({ status: "ready", data: cached }); return; }
    setState({ status: "loading" });
    void loadSources(item.generationId).then((data) => {
      if (!alive) return;
      setState(data ? { status: "ready", data } : { status: "error" });
    });
    return () => { alive = false; };
  }, [item.generationId]);

  const data = state.data;
  // Each photo once. A shot may have been sent the same photo twice (a clean
  // view repeated for fidelity) — that is one input photo, not two, and a
  // repeated URL would also be a repeated React key in the row below.
  const shots = data
    ? [
      ...data.references.map((url) => ({ url, kind: t("genv3.sourcesRefs") })),
      ...data.inspirations.map((url) => ({ url, kind: t("genv3.sourcesInsp") })),
      ...(data.marked ? [{ url: data.marked, kind: t("genv3.sourcesMarked") }] : []),
    ].filter((s, i, all) => all.findIndex((x) => x.url === s.url) === i)
    : [];
  // One row of four cells. Five or more sources give up the fourth tile to
  // the "+N" counter, so the row never wraps into a ragged second line.
  const MAX_TILES = shots.length > 4 ? 3 : 4;
  const shown = shots.slice(0, MAX_TILES);
  const overflow = shots.length - shown.length;

  return (
    <div data-sources data-sources-status={state.status} data-sources-gen={item.generationId} className="min-w-0 flex-1">
      {/* What the image was made from — named, so the row of photos is never
          mistaken for something to delete. */}
      <p data-sources-label className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-faint">{t("genv3.inputPhotos")}</p>
      {/* NO HEADING. A row of photographs at the top of a panel about an
          image is self-evident, and the reference leads with the pictures
          themselves. The explanatory hint goes with it: every tile already
          carries its own kind ("Zdjęcia referencyjne" / "Inspiracje") as a
          title and an aria-label, so the question it answered is answered by
          hovering the thing itself. */}
      {state.status === "loading" && (
        <div className="grid grid-cols-4 gap-2" aria-busy="true">
          {Array.from({ length: Math.min(Math.max(expected, 1), MAX_TILES) }, (_, i) => (
            <span key={i} className="skeleton aspect-[4/3] rounded-xl" />
          ))}
        </div>
      )}
      {state.status === "error" && (
        <p className="text-[11.5px] leading-relaxed text-faint">{t("genv3.sourcesFailed")}</p>
      )}
      {state.status === "ready" && data && (shots.length === 0 ? (
        <p className="text-[11.5px] leading-relaxed text-faint">
          {data.known ? t("genv3.sourcesNone") : t("genv3.sourcesUnknown")}
        </p>
      ) : (
        // Four across the panel: big enough to recognise the actual photo,
        // which is the entire point of the section.
        <div className="grid grid-cols-4 gap-2">
          {shown.map((s, i) => (
            <button key={s.url} type="button" title={s.kind} data-source-thumb
              aria-label={`${s.kind} — ${t("genv3.sourceAria", { n: i + 1 })}`}
              onClick={() => setLightbox(s.url)}
              className="aspect-[4/3] overflow-hidden rounded-xl bg-sunken ring-1 ring-[rgb(var(--hairline)/calc(var(--hairline-alpha)*2))] transition-all duration-150 hover:ring-[rgb(var(--accent)/0.6)]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.url} alt="" loading="lazy" className="h-full w-full object-cover" />
            </button>
          ))}
          {overflow > 0 && (
            <button type="button" data-source-more onClick={() => setLightbox(shots[MAX_TILES]!.url)}
              aria-label={t("genv3.sourceAria", { n: MAX_TILES + 1 })}
              className="flex aspect-[4/3] items-center justify-center rounded-xl border border-dashed border-[rgb(var(--hairline)/calc(var(--hairline-alpha)*2.5))] bg-sunken/50 text-[13px] font-bold tabular-nums text-muted transition-colors hover:border-[rgb(var(--accent)/0.5)] hover:text-accent">
              +{overflow}
            </button>
          )}
        </div>
      ))}

      {/* One reference, big. A source photo opened in a new tab left the
          seller's own image behind; here it comes back with a click. */}
      {lightbox && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/90 p-4" role="dialog" aria-modal="true">
          <button type="button" aria-label={t("common.close")} onClick={() => setLightbox(null)}
            className="absolute inset-0 cursor-zoom-out" />
          <div className="relative flex max-h-full max-w-4xl flex-col items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={lightbox} alt="" className="max-h-[80dvh] max-w-full rounded-xl object-contain" />
            {shots.length > 1 && (
              <div className="thin-scroll flex max-w-full gap-1.5 overflow-x-auto p-1">
                {shots.map((s) => (
                  <button key={s.url} type="button" onClick={() => setLightbox(s.url)} aria-label={s.kind}
                    className={cn("h-12 w-12 shrink-0 overflow-hidden rounded-lg ring-2 transition-all",
                      s.url === lightbox ? "ring-accent" : "opacity-70 ring-transparent hover:opacity-100")}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={s.url} alt="" className="h-full w-full object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * „ZDJĘCIA PO PACKSHOT AI” — a Miniaturka made with Packshot AI keeps the
 * photos it retouched (each a Retusz job in the library). Here are THIS
 * Miniaturka's own passes (never photos it was merely given), in its order:
 * open one, save one, or „Użyj w kolejnej generacji” — they are ADDED at the
 * end of the Miniaturka form (nothing there replaced; duplicates and the
 * limit of 10 counted, lib/thumbnail/reuse.ts), Packshot AI switched off (not
 * paid for twice), with the preview closed and no reload. Nothing for a
 * Miniaturka without them; a record that lost them since says nothing either.
 */
function RetouchedSection({ item, onClose }: { item: GalleryItem; onClose: () => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const [list, setList] = useState<Retouched[] | null>(() => cachedSources(item.generationId)?.retouched ?? null);
  const [open, setOpen] = useState<Retouched | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadSources(item.generationId).then((d) => { if (alive) setList(d?.retouched ?? []); });
    return () => { alive = false; };
  }, [item.generationId]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(null); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  if (!list || list.length === 0) return null;

  const use = () => {
    offerRetouched(list.map((r) => ({ ref: r.ref, original: r.original, url: r.thumbUrl })));
    onClose();
    // Already on the Miniaturka: the form takes them from the event. Else go
    // there — client-side, the offer waits for the form to mount.
    if (pathname !== THUMBNAIL_PATH) router.push(THUMBNAIL_PATH);
  };
  const save = async (r: Retouched, n: number) => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch(r.url);
      if (!res.ok) throw new Error("fetch");
      const blob = await res.blob();
      await saveBlob(blob, fileNameFor(`${item.product ?? "packshot"}-${n}`, blob.type || "image/png"));
    } catch { toast.error(t("genv3.downloadFailed")); }
    finally { setSaving(false); }
  };

  return (
    <div data-retouched className="space-y-2">
      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-faint">{t("genv3.retouched.title")}</p>
      <div className="grid grid-cols-4 gap-2">
        {list.map((r, i) => (
          <button key={r.ref} type="button" data-retouched-thumb onClick={() => setOpen(r)}
            aria-label={t("genv3.retouched.open", { n: i + 1 })}
            className="aspect-square overflow-hidden rounded-xl bg-sunken ring-1 ring-[rgb(var(--hairline)/calc(var(--hairline-alpha)*2))] transition-all hover:ring-[rgb(var(--accent)/0.6)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={r.thumbUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
          </button>
        ))}
      </div>
      <button type="button" onClick={use} data-retouched-use
        className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[rgb(var(--accent)/0.5)] px-3 text-[13px] font-semibold text-accent-strong transition-colors hover:bg-[rgb(var(--accent)/0.08)] dark:text-accent">
        <Sparkles size={14} aria-hidden />{t("genv3.retouched.use")}
      </button>
      {open && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/90 p-4" role="dialog" aria-modal="true" data-no-pull>
          <button type="button" aria-label={t("common.close")} onClick={() => setOpen(null)} className="absolute inset-0 cursor-zoom-out" />
          <div className="relative flex max-h-full max-w-4xl flex-col items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={open.url} alt="" className="max-h-[78dvh] max-w-full rounded-xl object-contain" />
            <div className="flex gap-2">
              <button type="button" disabled={saving} onClick={() => void save(open, list.indexOf(open) + 1)} data-retouched-download
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white px-4 text-[13px] font-semibold text-black disabled:opacity-60">
                {saving ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Download size={15} aria-hidden />}{t("genv3.downloadShort")}
              </button>
              <button type="button" onClick={() => setOpen(null)}
                className="flex min-h-[44px] items-center gap-2 rounded-xl bg-white/15 px-4 text-[13px] font-semibold text-white">
                <X size={15} aria-hidden />{t("common.close")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The prompt this exact image was rendered from. Long prompts are clipped to
 * a readable box with an expander rather than turned into a scrolling wall —
 * the panel below it still has to be reachable.
 */
function PromptBox({ text, onCopy }: { text: string | null; onCopy: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const long = (text?.length ?? 0) > 220;
  return (
    // NO "Prompt" HEADING. The spark on the left says what this box is, and a
    // seller reading their own sentence back does not need it labelled.
    <div className="relative rounded-xl border border-line bg-sunken/50 py-3 pl-9 pr-9">
      <Sparkles size={14} aria-hidden className="absolute left-3 top-3.5 text-accent" />
      <p data-details-prompt className={cn("whitespace-pre-line text-[12.5px] leading-relaxed text-ink",
        !open && long && "line-clamp-4")}>
        {text ?? <span className="text-faint">{t("genv3.noPrompt")}</span>}
      </p>
      {long && (
        <button type="button" data-prompt-expand onClick={() => setOpen((v) => !v)}
          className="mt-1.5 text-[11.5px] font-semibold text-faint transition-colors hover:text-accent">
          {open ? t("genv3.promptCollapse") : t("genv3.promptExpand")}
        </button>
      )}
      {text && (
        <button type="button" aria-label={t("genv3.copyPrompt")} onClick={onCopy}
          className="absolute right-2 top-2.5 rounded-lg p-1.5 text-faint transition-colors hover:bg-raised hover:text-ink">
          <Copy size={13} aria-hidden />
        </button>
      )}
    </div>
  );
}

/**
 * ONE FACT, ONE CELL — the tiles of the info grid. An icon in a tinted
 * square, the name of the thing, then the thing. Two of these per row read
 * faster than six dotted leader lines, which is what the reference is really
 * saying: the panel is scanned, not read.
 */
function InfoTile({ icon: Icon, label, value }: { icon: typeof Cpu; label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-xl border border-line bg-sunken/50 p-2.5">
      <span aria-hidden
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft/60 text-accent">
        <Icon size={15} />
      </span>
      <div className="min-w-0">
        <p className="truncate text-[11px] leading-tight text-faint">{label}</p>
        <p className="truncate text-[12.5px] font-semibold leading-tight text-ink" title={value}>{value}</p>
      </div>
    </div>
  );
}

function MetaRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="shrink-0 text-faint">{label}</dt>
      <span aria-hidden className="min-w-4 flex-1 border-b border-dotted border-[rgb(var(--hairline)/calc(var(--hairline-alpha)*2))]" />
      <dd className="min-w-0 truncate text-right font-semibold text-ink">{value}</dd>
    </div>
  );
}

function EditTile({ icon: Icon, title, sub, onClick, disabled, soonLabel, busy }: {
  icon: typeof Expand; title: string; sub: string;
  onClick?: () => void; disabled?: boolean; soonLabel?: string; busy?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled || busy} data-edit-tile
      className={cn(
        "relative rounded-xl border border-line bg-sunken/40 p-2.5 text-left transition-colors duration-200",
        disabled ? "cursor-default opacity-55" : "hover:border-[rgb(var(--accent)/0.4)] hover:bg-raised",
      )}>
      {busy
        ? <Loader2 size={14} className="mb-1 animate-spin text-accent" aria-hidden />
        : <Icon size={14} aria-hidden className="mb-1 text-muted" />}
      <span className="block text-[12px] font-semibold leading-tight">{title}</span>
      <span className="mt-0.5 block text-[10.5px] leading-snug text-faint">{sub}</span>
      {soonLabel && <span className="absolute right-2 top-2"><Badge tone="neutral">{soonLabel}</Badge></span>}
    </button>
  );
}

async function toPng(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width; canvas.height = bmp.height;
  canvas.getContext("2d")!.drawImage(bmp, 0, 0);
  return await new Promise((resolve, reject) =>
    canvas.toBlob((b) => b ? resolve(b) : reject(new Error("png")), "image/png"));
}

