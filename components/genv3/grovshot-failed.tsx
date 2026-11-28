"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, RotateCcw, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/lib/notify";
import { adoptAccepted } from "@/lib/inflight/store";
import { parseRatioLabel } from "@/lib/asset-ratio";
import { cn } from "@/lib/utils";

/**
 * GROVSHOT — A SHOT THAT WAS NOT DELIVERED, AS A GALLERY TILE (28.11.2026).
 *
 * The list is SERVER state (/api/grovshot/failed-shots, 0187): it survives a
 * refresh, a closed app and another device, and stays until the shot is
 * delivered by a retry or the customer dismisses the notice (which hides the
 * notice only — the order, its images and its history stay).
 *
 * The billing line says what the ledger did: "not charged" (a shot is charged
 * only when delivered) or "refunded" (a charge that came back) — never a
 * refund that did not happen. "Spróbuj ponownie" generates THAT shot again on
 * its stored prompt and references (start-shot.ts `retry`), at the single-shot
 * price shown in the confirmation before anything is sent; one run whatever
 * the clicks or devices. A shot that has no stored prompt (stopped before
 * generation), or that the provider refused for safety, offers no retry and
 * says why. The tile keeps the ordered shape.
 */

export type FailedShotItem = {
  runId: string; shot: number; attemptRunId: string; reason: string; retryable: boolean;
  charge: "not_charged" | "refunded" | "charged"; attempts: number; hadVersion: boolean;
  aspectRatio: string; resolution: string; ordered: number; at: string; price: number | null;
};

const key = (i: Pick<FailedShotItem, "runId" | "shot">) => `${i.runId}:${i.shot}`;
const RETRY_ERRORS = ["insufficient_credits", "too_many_runs", "rate_limited", "concurrency_limit", "order_in_progress",
  "shot_not_retryable", "already_delivered", "engine_unavailable"];

/** The member's notices, refreshed on mount, on focus / return to the tab, and when `bump` changes (an order settled). */
export function useFailedShots(enabled: boolean, bump: number) {
  const [items, setItems] = useState<FailedShotItem[]>([]);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!enabled) return;
    const mine = ++seq.current;
    try {
      const res = await fetch("/api/grovshot/failed-shots", { cache: "no-store" });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; items?: FailedShotItem[] } | null;
      // A late answer never overwrites a newer one.
      if (mine === seq.current && json?.ok && Array.isArray(json.items)) setItems(json.items);
    } catch { /* keep what is shown */ }
  }, [enabled]);
  useEffect(() => { void load(); }, [load, bump]);
  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => { if (document.visibilityState === "visible") void load(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => { window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); };
  }, [enabled, load]);
  const drop = useCallback((i: Pick<FailedShotItem, "runId" | "shot">) => setItems((xs) => xs.filter((x) => key(x) !== key(i))), []);
  return { items, reload: load, drop };
}

export const failedAspect = (i: FailedShotItem) => parseRatioLabel(i.aspectRatio) ?? 1;

export function FailedShotTile({ item, aspect, onGone, onReload, className, style }: {
  item: FailedShotItem; aspect: number; onGone: (i: FailedShotItem) => void; onReload: () => void;
  className?: string; style?: React.CSSProperties;
}) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const [price, setPrice] = useState<number | null>(item.price);
  const [repriced, setRepriced] = useState(false);
  const [busy, setBusy] = useState(false);
  const whole = item.shot === 0;

  const reasonText = t(`gsv2.failed.reason.${item.reason}`);
  const chargeText = item.charge === "refunded" ? t("gsv2.failed.refunded")
    : item.charge === "charged" ? t("gsv2.failed.chargedOrder") : whole ? t("gsv2.failed.orderNotCharged") : t("gsv2.failed.notCharged");

  async function dismiss() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/grovshot/failed-shots", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: item.runId, shot: item.shot, attemptRunId: item.attemptRunId }),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      if (json?.ok) onGone(item);
      else toast.error(t("gsv2.failed.dismissFailed"));
    } catch {
      toast.error(t("gsv2.failed.dismissFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function retry() {
    if (busy || price === null) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/grovshot/runs/${item.runId}/regenerate`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ shot: item.shot, quotedTotal: price, retry: true }),
      });
      const json = (await res.json().catch(() => ({ ok: false }))) as { ok?: boolean; runId?: string; error?: string; quote?: { total?: number } };
      if (json.ok && json.runId) {
        setConfirming(false);
        adoptAccepted({ id: json.runId, kind: "run", tool: "prompts", operation: "grovshot_v2", expected: 1, ratio: item.aspectRatio, preview: null });
        toast.success(t("gsv2.failed.retryStarted"));
        onGone(item);
        return;
      }
      if (json.error === "price_changed" && typeof json.quote?.total === "number") {
        // The price shown was not the live one: show the new one, confirm again.
        setPrice(json.quote.total);
        setRepriced(true);
        return;
      }
      setConfirming(false);
      toast.error(t(`gsv2.failed.err.${RETRY_ERRORS.includes(json.error ?? "") ? json.error : "generic"}`));
      if (json.error === "shot_not_retryable" || json.error === "already_delivered" || json.error === "order_in_progress") onReload();
    } catch {
      setConfirming(false);
      toast.error(t("gsv2.failed.err.generic"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-failed-shot data-state="failed" title={`${reasonText} ${chargeText}`} data-reason={item.reason} data-charge={item.charge} data-retryable={item.retryable || undefined}
      className={cn("inflight-tile failed-shot w-full min-w-0", className)} style={{ aspectRatio: String(aspect), ...style }}>
      <div className="relative z-10 flex h-full min-h-0 flex-col p-2">
        <div className="flex min-h-0 items-start justify-between gap-1">
          <span className="truncate rounded-md bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white/80">
            {whole ? t("gsv2.failed.order", { n: item.ordered }) : t("gsv2.failed.shot", { k: item.shot, n: item.ordered })}
          </span>
          <button type="button" onClick={dismiss} disabled={busy} data-failed-dismiss-x
            aria-label={t("gsv2.failed.dismiss")} title={t("gsv2.failed.dismiss")}
            className="shrink-0 rounded-full bg-black/45 p-1 text-white/80 backdrop-blur transition-colors hover:bg-black/65 hover:text-white">
            <X size={11} aria-hidden />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 overflow-y-auto px-1 text-center">
          <AlertTriangle size={17} aria-hidden className="fs-icon shrink-0 text-amber-300" />
          <span className="fs-title line-clamp-2 text-[11.5px] font-semibold leading-tight text-white" data-failed-title>
            {whole ? t("gsv2.failed.orderTitle") : item.hadVersion ? t("gsv2.failed.versionTitle") : t("gsv2.failed.title")}
          </span>
          <span className="fs-reason line-clamp-3 max-w-[18rem] text-[10.5px] leading-snug text-white/70" data-failed-reason>{reasonText}</span>
          <span className="fs-charge line-clamp-2 max-w-[18rem] text-[10.5px] font-medium leading-snug text-white/85" data-failed-charge>{chargeText}</span>
          <span className="mt-1 flex flex-wrap items-center justify-center gap-1">
            {item.retryable && price !== null && (
              <button type="button" onClick={() => setConfirming(true)} disabled={busy} data-failed-retry
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-white/90 px-2 py-1 text-[11px] font-semibold text-[#111] transition-colors hover:bg-white">
                <RotateCcw size={11} aria-hidden />
                <span className="fs-long">{t("gsv2.failed.retry", { n: price })}</span>
                <span className="fs-short">{t("gsv2.failed.retryShort", { n: price })}</span>
              </button>
            )}
            <button type="button" onClick={dismiss} disabled={busy} data-failed-dismiss
              className="fs-dismiss-text inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-white/10 px-2 py-1 text-[11px] font-semibold text-white/85 transition-colors hover:bg-white/20">
              {busy && !confirming ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <X size={11} aria-hidden />}
              <span className="fs-long">{t("gsv2.failed.dismiss")}</span>
              <span className="fs-short">{t("gsv2.failed.dismissShort")}</span>
            </button>
          </span>
        </div>
      </div>

      <Modal portal open={confirming} onClose={() => { setConfirming(false); setRepriced(false); }} title={t("gsv2.failed.confirmTitle")}>
        <p className="text-sm leading-relaxed text-muted" data-failed-confirm-body>{t("gsv2.failed.confirmBody", { k: item.shot, n: price ?? 0 })}</p>
        {repriced && <p className="mt-2 text-[12.5px] font-medium text-ink" data-failed-repriced>{t("gsv2.failed.repriced", { n: price ?? 0 })}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={() => { setConfirming(false); setRepriced(false); }}
            className="h-10 rounded-xl px-4 text-sm font-semibold text-muted transition-colors hover:bg-raised hover:text-ink">
            {t("common.cancel")}
          </button>
          <button type="button" onClick={retry} disabled={busy} data-failed-retry-confirm
            className="cta inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-sm font-semibold">
            {busy && <Loader2 size={14} className="animate-spin" aria-hidden />}
            {t("gsv2.failed.confirm", { n: price ?? 0 })}
          </button>
        </div>
      </Modal>
    </div>
  );
}
