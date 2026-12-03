"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "@/lib/notify";
import { useI18n } from "@/lib/i18n/provider";
import { snapQuality, unitPrice, type GalleryItem, type GenModel } from "@/components/genv3/types";
import { cn } from "@/lib/utils";

/**
 * "WYGENERUJ PONOWNIE" — the plain retake, the same two steps as GrovShot's
 * ShotRegenButton (pre-launch, 03.12.2026). No editor: the first click arms
 * the button ("Potwierdź · N kr."), the second sends one request to the
 * EXISTING endpoint (`/api/generations/regenerate`) with the generation id
 * alone — the server re-reads ownership, the stored prompt, the references,
 * the model and the original's quality, and charges its own price. The new
 * image is a separate result; the original is untouched.
 *
 * THE PRICE is the model's own price (`ai_models.pricing`, delivered by the
 * backend in `models`) at this image's size and quality — exactly what the
 * correction editor quotes. Nothing is hardcoded.
 *
 * NEVER A SILENT SWAP. When the model that made the image is not offered any
 * more, the button says so and sends nothing; choosing another model is the
 * editor's job ("Popraw…"), where the customer sees the switch.
 *
 * One request per confirmation: `busy` and a ref guard a double click, and
 * the server itself refuses a second live retake of the same job
 * (`already_running`).
 */
const ARM_MS = 5_000;

export type QuickRegen = {
  models: GenModel[];
  balance: number;
  /** Called after the server accepted the retake, with the credits it quoted. */
  onDone: (credits: number) => void | Promise<void>;
};

/** The retake's price, or null when the image's own model is not available. */
export function quickRegenPrice(item: GalleryItem, models: GenModel[]): number | null {
  const m = models.find((x) => x.id === item.modelId);
  if (!m) return null;
  const mode = item.origin === "engine" ? "managed" : "custom";
  const size = item.resolution && m.resolutions.includes(item.resolution) ? item.resolution : m.resolutions[0] ?? "1K";
  const price = unitPrice(m, size, mode, snapQuality(m, item.quality ?? "medium"));
  return price > 0 ? price : null;
}

export function QuickRegenButton({ item, regen, variant }: {
  item: GalleryItem;
  regen: QuickRegen;
  /** cta: the image view's full-width action · bar: the phone's bottom bar ·
   *  tile: the pill on a gallery card. */
  variant: "cta" | "bar" | "tile";
}) {
  const { t } = useI18n();
  const price = quickRegenPrice(item, regen.models);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  useEffect(() => {
    if (!armed) return;
    const id = window.setTimeout(() => setArmed(false), ARM_MS);
    return () => window.clearTimeout(id);
  }, [armed]);
  // Another image in the same view starts unarmed.
  useEffect(() => { setArmed(false); }, [item.assetId]);

  const send = async () => {
    if (sending.current || price === null) return;
    sending.current = true;
    setBusy(true);
    try {
      const res = await fetch("/api/generations/regenerate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generationId: item.generationId }),
      });
      const json = (await res.json().catch(() => ({ ok: false }))) as { ok: boolean; error?: string; credits?: number };
      setArmed(false);
      if (json.ok) {
        toast.success(t("genv3.regenDone"));
        await regen.onDone(typeof json.credits === "number" ? json.credits : price);
      } else if (json.error === "insufficient_credits") {
        toast.error(t("studio.err.insufficient_credits"));
      } else if (json.error === "already_running") {
        toast.error(t("genv3.regenRunning"));
      } else {
        const known = json.error ? t(`studio.err.${json.error}`, {}) : "";
        toast.error(known && known !== `studio.err.${json.error}` ? known : t("common.error"));
      }
    } catch {
      setArmed(false);
      toast.error(t("common.error"));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const click = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    if (price === null) { toast.error(t("genv3.regenModelUnavailable")); return; }
    if (!armed) {
      if (price > regen.balance) { toast.error(t("studio.err.insufficient_credits")); return; }
      setArmed(true);
      return;
    }
    void send();
  };

  const unavailable = price === null;
  const icon = busy
    ? <Loader2 size={variant === "bar" ? 18 : variant === "tile" ? 12 : 15} className="shrink-0 animate-spin" aria-hidden />
    : <RefreshCw size={variant === "bar" ? 18 : variant === "tile" ? 12 : 15} className="shrink-0" aria-hidden />;
  const full = armed
    ? t("gsv2.sets.regenArm", { n: price ?? 0 })
    : price !== null ? t("gsv2.sets.regenCta", { n: price }) : t("genv3.regen");
  const short = armed
    ? t("gsv2.sets.regenArm", { n: price ?? 0 })
    : price !== null ? t("genv3.regenShortPrice", { n: price }) : t("genv3.regenShort");

  if (variant === "bar") {
    return (
      <button type="button" onClick={click} disabled={busy} data-quick-regen data-bar-regen data-armed={armed || undefined}
        aria-label={full} aria-disabled={unavailable || undefined}
        className={cn("flex min-h-[48px] w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-semibold disabled:opacity-70",
          armed ? "bg-accent text-white" : "text-ink active:bg-raised", unavailable && "opacity-60")}>
        {icon}
        <span className="max-w-full truncate whitespace-nowrap">{short}</span>
      </button>
    );
  }
  if (variant === "cta") {
    return (
      <button type="button" onClick={click} disabled={busy} data-quick-regen data-regen-cta data-armed={armed || undefined}
        aria-disabled={unavailable || undefined}
        className={cn("flex h-12 w-full items-center justify-center gap-2 rounded-xl px-3 text-[13.5px] font-semibold disabled:opacity-70",
          armed ? "bg-accent text-white hover:bg-accent/90" : "cta", unavailable && "opacity-60")}>
        {icon}
        <span className="truncate">{full}</span>
      </button>
    );
  }
  return (
    <div className={cn("card-rail absolute inset-x-0 z-10 flex justify-center px-2", item.fresh ? "bottom-8" : "bottom-2", armed && "!opacity-100")}>
      <button type="button" onClick={click} disabled={busy} data-quick-regen data-armed={armed || undefined}
        aria-label={full} title={full} aria-disabled={unavailable || undefined}
        className={cn(
          "inline-flex min-w-0 max-w-full items-center gap-1 overflow-hidden whitespace-nowrap rounded-full border px-2 py-1.5 text-[10.5px] font-semibold shadow-e2 backdrop-blur-md transition-colors disabled:opacity-70 sm:px-3 sm:text-[11.5px]",
          armed ? "border-accent bg-accent text-white hover:bg-accent/90" : "border-white/20 bg-black/55 text-white hover:bg-black/70",
          unavailable && "opacity-60",
        )}>
        {icon}
        <span aria-hidden className="min-w-0 truncate">{armed ? t("gsv2.sets.regenArmNoPrice") : t("gsv2.sets.regen")}</span>
        {price !== null && <span aria-hidden className="shrink-0">{t("gsv2.sets.regenPrice", { n: price })}</span>}
      </button>
    </div>
  );
}
