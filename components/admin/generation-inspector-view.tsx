"use client";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, ImageOff, Loader2, RotateCw, ShieldCheck, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { Badge } from "@/components/ui/badge";
import { cn, formatDate } from "@/lib/utils";
import type { AdminGenFile } from "@/lib/admin-generation-types";
import { GenerationLightbox, type LightboxItem } from "./generation-lightbox";
import { AutomationSection } from "./generation-automation";
import type { Box, Phase } from "./generation-inspector";

/**
 * THE INSPECTOR'S DIALOG (V4.05) — loaded on the first open (next/dynamic),
 * rendered from the state the list-side root owns. Everything shown is plain
 * text or a picture from the admin file route; nothing here fetches data.
 */

const TONE: Record<string, "success" | "warning" | "accent" | "danger" | "neutral"> = {
  queued: "neutral", processing: "accent", completed: "success", failed: "danger", cancelled: "neutral",
};

const fileUrl = (token: string, v: "thumb" | "preview" | "full") =>
  `/api/admin/generations/file?v=${v}&t=${encodeURIComponent(token)}`;

export function InspectorView({ state, box, dialogRef, closeRef, onClose, onRetry, onOpenBox, onMoveBox, onCloseBox }: {
  state: Phase;
  box: Box | null;
  dialogRef: React.RefObject<HTMLDivElement | null>;
  closeRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onRetry: (id: string) => void;
  onOpenBox: (b: Box) => void;
  onMoveBox: (index: number) => void;
  onCloseBox: () => void;
}) {
  const { t, locale } = useI18n();
  // Focus lands on the close button when the dialog appears.
  useEffect(() => { closeRef.current?.focus(); }, [closeRef]);

  const details = state?.phase === "ready" ? state.details : null;
  const toolLabel = details ? t(`admin.genInspector.tool.${details.tool}`) : "";
  const items = useMemo((): Record<Box["list"], LightboxItem[]> => {
    if (!details) return { outputs: [], references: [] };
    const make = (f: AdminGenFile, label: string): LightboxItem => ({
      src: (v) => fileUrl(f.token, v), label, width: f.width, height: f.height,
    });
    return {
      outputs: details.outputs.map((o) => make(o,
        [t("admin.genInspector.output"), o.shot ? t("admin.genInspector.shot", { n: o.shot }) : null,
          o.current && details.set ? t("admin.genInspector.current") : null].filter(Boolean).join(" · "))),
      references: details.references.items.map((r) => make(r,
        `${t("admin.genInspector.reference")} · ${t(`admin.genInspector.ref.${r.kind}`)}`)),
    };
  }, [details, t]);

  const dialog = (
    <div className="fixed inset-0 z-[60] flex items-stretch justify-center sm:items-center" data-admin-generation-inspector>
      <div className="scrim animate-fade absolute inset-0 hidden backdrop-blur-[2px] sm:block" onClick={onClose} aria-hidden />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="gen-inspector-title"
        className={cn(
          "overlay thin-scroll relative flex w-full flex-col overflow-y-auto overscroll-contain",
          "h-[100dvh] pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]",
          "sm:m-4 sm:h-auto sm:max-h-[90dvh] sm:max-w-5xl sm:rounded-2xl sm:pb-0 sm:pt-0",
        )}>
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-line bg-[rgb(var(--surface))] px-4 py-3 sm:px-6 sm:py-4">
          <div className="min-w-0">
            <h2 id="gen-inspector-title" className="font-display text-base font-semibold">{t("admin.genInspector.title")}</h2>
            {details?.product && <p className="truncate text-[13px] text-muted">{details.product}</p>}
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label={t("common.close")}
            className="flex size-10 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink">
            <X size={18} aria-hidden />
          </button>
        </div>

        <div className="space-y-6 px-4 py-5 sm:px-6 sm:py-6">
          <p className="flex items-start gap-2 rounded-xl bg-raised px-3 py-2.5 text-[12px] leading-relaxed text-muted">
            <ShieldCheck size={15} className="mt-0.5 shrink-0" aria-hidden />
            <span>{t("admin.genInspector.privacy")}</span>
          </p>

          {state.phase === "loading" && (
            <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
              <Loader2 size={18} className="animate-spin" aria-hidden />{t("admin.genInspector.loading")}
            </div>
          )}

          {state.phase === "error" && (
            <div role="alert" className="flex flex-col items-center gap-3 py-14 text-center text-sm text-muted">
              <p>{t(`admin.genInspector.err.${state.error}`)}</p>
              {(state.error === "failed" || state.error === "unavailable") && (
                <button type="button" onClick={() => onRetry(state.id)}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-raised px-4 text-[13px] font-medium text-ink hover:bg-raised/70">
                  <RotateCw size={14} aria-hidden />{t("admin.genInspector.retry")}
                </button>
              )}
            </div>
          )}

          {details && (
            <div key={details.id} className="space-y-7">
              {/* A — what the row already says */}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
                <Field label={t("admin.genInspector.f.workspace")}>{details.workspace ?? "—"}</Field>
                <Field label={t("admin.genInspector.f.product")}>{details.product ?? "—"}</Field>
                <Field label={t("admin.genInspector.f.tool")}>{toolLabel}</Field>
                <Field label={t("admin.genInspector.f.status")}>
                  <Badge tone={TONE[details.status] ?? "neutral"} dot>{t(`history.st.${details.status}`)}</Badge>
                </Field>
                <Field label={t("admin.genInspector.f.credits")}>
                  <span className="tabular-nums">{details.credits ?? "—"}</span>
                </Field>
                <Field label={t("admin.genInspector.f.date")}>{formatDate(details.createdAt, locale)}</Field>
              </dl>

              {/* B — outputs */}
              <section aria-labelledby="gi-out">
                <SectionTitle id="gi-out" title={t("admin.genInspector.outputs")} count={details.outputs.length} />
                {details.set && (
                  <p className="-mt-1 mb-3 text-[12px] text-muted">
                    {t(details.set.kind === "run" ? "admin.genInspector.setRun" : "admin.genInspector.setSession", { n: details.set.jobs })}
                    {details.set.withoutResult > 0 && ` · ${t("admin.genInspector.setMissing", { n: details.set.withoutResult })}`}
                  </p>
                )}
                {details.outputs.length === 0 ? (
                  <Empty>{t("admin.genInspector.outputsEmpty")}</Empty>
                ) : (
                  <Grid>
                    {details.outputs.map((o, i) => (
                      <Tile key={o.token} file={o} alt={items.outputs[i]?.label ?? ""}
                        onOpen={() => onOpenBox({ list: "outputs", index: i })}
                        badge={o.current && details.set ? t("admin.genInspector.current") : o.shot ? t("admin.genInspector.shot", { n: o.shot }) : null}
                        highlight={o.current && !!details.set} />
                    ))}
                  </Grid>
                )}
              </section>

              {/* C — references */}
              <section aria-labelledby="gi-ref">
                <SectionTitle id="gi-ref" title={t("admin.genInspector.references")} count={details.references.items.length} />
                {details.references.items.length === 0 ? (
                  <Empty>
                    {t("admin.genInspector.referencesEmpty")}
                    {!details.references.known && <span className="mt-1 block text-[12px]">{t("admin.genInspector.referencesUnknown")}</span>}
                  </Empty>
                ) : (
                  <Grid>
                    {details.references.items.map((r, i) => (
                      <Tile key={r.token} file={r} alt={items.references[i]?.label ?? ""}
                        onOpen={() => onOpenBox({ list: "references", index: i })}
                        badge={t(`admin.genInspector.ref.${r.kind}`)} />
                    ))}
                  </Grid>
                )}
              </section>

              {/* C2 — the recorded automation run, GrovShot only (V4.06), fetched when opened */}
              {details.tool === "grovshot" && <AutomationSection jobId={details.id} />}

              {/* D — the customer's own prompt, „Stwórz zdjęcie” only */}
              {details.prompt && <PromptSection text={details.prompt.text} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {typeof document !== "undefined" && createPortal(dialog, document.body)}
      {details && box && items[box.list].length > 0 && (
        <GenerationLightbox items={items[box.list]} index={Math.min(box.index, items[box.list].length - 1)}
          onIndex={onMoveBox} onClose={onCloseBox} />
      )}
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-[10px] font-medium uppercase tracking-[0.08em] text-faint">{label}</dt>
      <dd className="mt-1 min-w-0 break-words text-[13px] leading-snug text-ink">{children}</dd>
    </div>
  );
}

function SectionTitle({ id, title, count }: { id: string; title: string; count?: number }) {
  return (
    <h3 id={id} className="mb-3 flex items-baseline gap-2 text-sm font-semibold">
      {title}
      {count !== undefined && <span className="text-[12px] font-medium tabular-nums text-muted">({count})</span>}
    </h3>
  );
}

function Grid({ children }: { children: React.ReactNode }) {
  return <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">{children}</ul>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">{children}</p>;
}

/** A grid tile: the small copy only (never the original), shown whole. */
function Tile({ file, alt, onOpen, badge, highlight }: {
  file: AdminGenFile; alt: string; onOpen: () => void; badge?: string | null; highlight?: boolean;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<"loading" | "ready" | "missing">("loading");
  const missing = status === "missing";
  return (
    <li>
      <button type="button" onClick={onOpen} disabled={missing}
        aria-label={missing ? `${alt} — ${t("admin.genInspector.fileMissing")}` : `${alt} — ${t("admin.genInspector.openImage")}`}
        className={cn(
          "group relative block aspect-square w-full overflow-hidden rounded-xl border bg-raised",
          highlight ? "border-accent2 ring-1 ring-accent2" : "border-line",
          !missing && "cursor-zoom-in hover:border-ink/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent2",
        )}>
        {!missing && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={fileUrl(file.token, "thumb")} alt="" loading="lazy" decoding="async" draggable={false}
            // A picture already decoded before React listened (memory cache) still counts as loaded.
            ref={(el) => { if (el?.complete && el.naturalWidth > 0) setStatus((s) => (s === "loading" ? "ready" : s)); }}
            onLoad={() => setStatus("ready")} onError={() => setStatus("missing")}
            className={cn("h-full w-full object-contain transition-opacity", status === "ready" ? "opacity-100" : "opacity-0")} />
        )}
        {status === "loading" && <span aria-hidden className="absolute inset-0 animate-pulse bg-raised" />}
        {missing && (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-2 text-center text-[11px] text-muted">
            <ImageOff size={18} aria-hidden />{t("admin.genInspector.fileMissing")}
          </span>
        )}
        {badge && (
          <span className="absolute left-1.5 top-1.5 max-w-[calc(100%-0.75rem)] truncate rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white">
            {badge}
          </span>
        )}
      </button>
    </li>
  );
}

function PromptSection({ text }: { text: string | null }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch {
      setCopied("fail");
    }
    window.setTimeout(() => setCopied("idle"), 2000);
  };
  return (
    <section aria-labelledby="gi-prompt">
      <div className="mb-3 flex items-center justify-between gap-3">
        <SectionTitle id="gi-prompt" title={t("admin.genInspector.prompt")} />
        {text && (
          <button type="button" onClick={() => void copy()}
            aria-label={t("admin.genInspector.copy")} title={t("admin.genInspector.copy")}
            className="-mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium text-muted hover:bg-raised hover:text-ink">
            {copied === "ok" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            <span aria-live="polite">
              {copied === "ok" ? t("admin.genInspector.copied") : copied === "fail" ? t("admin.genInspector.copyFailed") : t("admin.genInspector.copyShort")}
            </span>
          </button>
        )}
      </div>
      {text ? (
        // Plain text only: React escapes it, nothing is parsed as HTML or Markdown.
        <pre data-admin-prompt className="max-h-[40dvh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-raised px-4 py-3 font-sans text-[13px] leading-relaxed text-ink">
          {text}
        </pre>
      ) : (
        <Empty>{t("admin.genInspector.promptMissing")}</Empty>
      )}
    </section>
  );
}
