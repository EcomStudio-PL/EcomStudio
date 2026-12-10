"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, ImageOff, Loader2, Maximize2, Minus, Plus, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ZoomPan } from "@/components/genv3/zoom-pan";
import { cn } from "@/lib/utils";

/**
 * THE INSPECTOR'S FULL-SIZE VIEW (V4.05) — one picture at a time, at its
 * original resolution, from the admin file route (never a storage URL).
 *
 * The picture is shown whole (`object-contain`, never cropped or stretched)
 * and moved with the same ZoomPan the customer details view uses. On top of
 * it: pinch and double-tap on a phone, the wheel and double-click on a
 * desktop, a 1:1 step (one image pixel per screen pixel) and a swipe to the
 * neighbour while at "fit". The stage claims `touch-action: none`, so a pinch
 * zooms the PICTURE, never the page — the browser's own zoom stays untouched.
 *
 * If the original cannot be loaded (a render bigger than a function may
 * return, a network fault), the lightbox falls back to the preview once and
 * says so; if that fails too, it says the file is no longer available.
 */

export type LightboxItem = { src: (v: "full" | "preview") => string; label: string; width: number | null; height: number | null };

const FIT = 100;
const MAX = 800;
const clamp = (z: number) => Math.min(MAX, Math.max(FIT, z));

export function GenerationLightbox({ items, index, onIndex, onClose }: {
  items: LightboxItem[];
  index: number;
  onIndex: (next: number) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const item = items[index];
  const [zoom, setZoom] = useState(FIT);
  const [variant, setVariant] = useState<"full" | "preview">("full");
  const [status, setStatus] = useState<"loading" | "ready" | "fallback" | "missing">("loading");
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // A new picture starts fresh: fit, original, loading.
  const srcKey = item ? item.src("full") : "";
  useEffect(() => {
    setZoom(FIT); setVariant("full"); setStatus("loading"); setNatural(null);
  }, [index, srcKey]);

  useEffect(() => { closeBtn.current?.focus(); }, []);

  const go = useCallback((dir: 1 | -1) => {
    if (items.length < 2) return;
    onIndex((index + dir + items.length) % items.length);
  }, [index, items.length, onIndex]);

  /** One image pixel per device-independent pixel, from the fitted layout size. */
  const actualSize = useCallback(() => {
    const img = stage.current?.querySelector("img");
    if (!img || !img.naturalWidth || !img.offsetWidth) return FIT;
    return clamp(Math.round((img.naturalWidth / img.offsetWidth) * 100));
  }, []);

  // Keyboard: Escape, arrows, + / − / 0. The inspector ignores keys while this is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
      else if (e.key === "+" || e.key === "=") setZoom((z) => clamp(z * 1.25));
      else if (e.key === "-") setZoom((z) => clamp(z / 1.25));
      else if (e.key === "0") setZoom(FIT);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose]);

  // load / error do not bubble: listen in the capture phase on the stage.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onLoad = (e: Event) => {
      const img = e.target as HTMLImageElement;
      if (img.tagName !== "IMG") return;
      setNatural({ w: img.naturalWidth, h: img.naturalHeight });
      setStatus(variant === "full" ? "ready" : "fallback");
    };
    const onError = (e: Event) => {
      if ((e.target as HTMLElement).tagName !== "IMG") return;
      if (variant === "full") setVariant("preview");
      else setStatus("missing");
    };
    el.addEventListener("load", onLoad, true);
    el.addEventListener("error", onError, true);
    return () => { el.removeEventListener("load", onLoad, true); el.removeEventListener("error", onError, true); };
  }, [variant]);

  // Touch: pinch to zoom, double-tap, swipe at fit. Wheel: zoom.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    let pinch: { d0: number; z0: number } | null = null;
    let swipe: { x: number; y: number } | null = null;
    let lastTap = { t: 0, x: 0, y: 0 };
    const dist = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinch = { d0: dist(e.touches[0], e.touches[1]) || 1, z0: zoomRef.current };
        swipe = null;
      } else if (e.touches.length === 1) {
        swipe = zoomRef.current <= FIT ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
      }
    };
    const onMove = (e: TouchEvent) => {
      if (pinch && e.touches.length === 2) {
        e.preventDefault();
        setZoom(clamp(Math.round(pinch.z0 * (dist(e.touches[0], e.touches[1]) / pinch.d0))));
      }
    };
    const onEnd = (e: TouchEvent) => {
      if (pinch) { if (e.touches.length < 2) pinch = null; return; }
      const end = e.changedTouches[0];
      if (!end) return;
      if (swipe) {
        const dx = end.clientX - swipe.x;
        const dy = end.clientY - swipe.y;
        swipe = null;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { go(dx < 0 ? 1 : -1); return; }
      }
      const now = Date.now();
      if (now - lastTap.t < 300 && Math.hypot(end.clientX - lastTap.x, end.clientY - lastTap.y) < 24) {
        setZoom((z) => (z > FIT ? FIT : clamp(200)));
        lastTap = { t: 0, x: 0, y: 0 };
      } else {
        lastTap = { t: now, x: end.clientX, y: end.clientY };
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((z) => clamp(Math.round(e.deltaY < 0 ? z * 1.15 : z / 1.15)));
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("wheel", onWheel);
    };
  }, [go]);

  if (!item) return null;
  const size = natural ?? (item.width && item.height ? { w: item.width, h: item.height } : null);
  const btn = "inline-grid size-10 place-items-center rounded-lg text-white/80 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40";

  const view = (
    <div role="dialog" aria-modal="true" aria-label={t("admin.genInspector.lightbox")}
      data-admin-lightbox
      className="fixed inset-0 z-[70] flex flex-col bg-black text-white">
      <div className="flex items-center gap-2 px-2 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] sm:px-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold tabular-nums">
            {t("admin.genInspector.counter", { a: index + 1, b: items.length })}
          </div>
          <div className="truncate text-xs text-white/60">
            {item.label}{size ? ` · ${size.w} × ${size.h} px` : ""}
          </div>
        </div>
        <button type="button" className={btn} onClick={() => setZoom((z) => clamp(z / 1.25))}
          disabled={zoom <= FIT} aria-label={t("admin.genInspector.zoomOut")}><Minus size={16} aria-hidden /></button>
        <button type="button" onClick={() => setZoom(FIT)}
          className="hidden min-w-[3.5rem] rounded-lg px-2 py-2 text-xs tabular-nums text-white/80 hover:bg-white/10 sm:block"
          aria-label={t("admin.genInspector.zoomFit")}>{Math.round(zoom)}%</button>
        <button type="button" className={btn} onClick={() => setZoom((z) => clamp(z * 1.25))}
          disabled={zoom >= MAX} aria-label={t("admin.genInspector.zoomIn")}><Plus size={16} aria-hidden /></button>
        <button type="button" className={btn} onClick={() => setZoom((z) => (z === actualSize() ? FIT : actualSize()))}
          aria-label={t("admin.genInspector.zoomActual")} title={t("admin.genInspector.zoomActual")}>
          <Maximize2 size={15} aria-hidden />
        </button>
        <button ref={closeBtn} type="button" className={btn} onClick={onClose} aria-label={t("common.close")}>
          <X size={18} aria-hidden />
        </button>
      </div>

      <div ref={stage} className="relative min-h-0 flex-1 touch-none select-none"
        onDoubleClick={() => setZoom((z) => (z > FIT ? FIT : clamp(200)))}>
        <div className={cn("h-full w-full", status === "missing" && "invisible")}>
          <ZoomPan src={item.src(variant)} alt={item.label} zoom={zoom} />
        </div>
        {status === "loading" && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <Loader2 size={28} className="animate-spin text-white/70" aria-label={t("admin.genInspector.loading")} />
          </div>
        )}
        {status === "missing" && (
          <div role="status" className="absolute inset-0 grid place-items-center p-6 text-center">
            <div className="flex flex-col items-center gap-3 text-white/80">
              <ImageOff size={32} aria-hidden />
              <p className="text-sm">{t("admin.genInspector.fileMissing")}</p>
            </div>
          </div>
        )}
        {items.length > 1 && (
          <>
            <button type="button" onClick={() => go(-1)} aria-label={t("admin.genInspector.prev")}
              className="absolute left-2 top-1/2 hidden size-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white hover:bg-black/70 sm:grid">
              <ChevronLeft size={22} aria-hidden />
            </button>
            <button type="button" onClick={() => go(1)} aria-label={t("admin.genInspector.next")}
              className="absolute right-2 top-1/2 hidden size-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white hover:bg-black/70 sm:grid">
              <ChevronRight size={22} aria-hidden />
            </button>
          </>
        )}
      </div>

      <div className="min-h-[2.5rem] px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 text-center text-xs text-white/60">
        {status === "fallback" ? t("admin.genInspector.previewShown") : t("admin.genInspector.lightboxHint")}
        {items.length > 1 && (
          <div className="mt-2 flex justify-center gap-6 sm:hidden">
            <button type="button" onClick={() => go(-1)} aria-label={t("admin.genInspector.prev")} className={btn}><ChevronLeft size={20} aria-hidden /></button>
            <button type="button" onClick={() => go(1)} aria-label={t("admin.genInspector.next")} className={btn}><ChevronRight size={20} aria-hidden /></button>
          </div>
        )}
      </div>
    </div>
  );
  return typeof document !== "undefined" ? createPortal(view, document.body) : null;
}
