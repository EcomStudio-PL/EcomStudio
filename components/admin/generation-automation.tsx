"use client";
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { ChevronDown, Loader2, RotateCw, Workflow } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { cn } from "@/lib/utils";
import type { AdminGenAutomation } from "@/lib/admin-generation-types";

/**
 * „Przebieg automatyzacji” in the Generacje inspector (V4.06), GrovShot jobs
 * only. Nothing is fetched until the admin opens the section; the run is then
 * shown by the EXISTING admin previews, unchanged (GrovBase Shot → Testy /
 * Jakość `RunView` for the lifestyle engine, Admin → GrovShot `GsV2RunCard`
 * for the early template pipeline), each loaded on demand. Read-only.
 */

const Spinner = ({ label }: { label: string }) => (
  <div role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-muted">
    <Loader2 size={16} className="animate-spin" aria-hidden />{label}
  </div>
);
const RunView = dynamic(() => import("@/components/admin/grovshot-shot-run-view").then((m) => m.RunView), { ssr: false });
const GsV2RunCard = dynamic(() => import("@/components/admin/grovshot-v2-run-card").then((m) => m.GsV2RunCard), { ssr: false });

type Phase =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "error"; error: "forbidden" | "not_found" | "unavailable" | "failed" }
  | { phase: "ready"; automation: AdminGenAutomation };

const errorOf = (status: number): "forbidden" | "not_found" | "unavailable" | "failed" =>
  status === 401 || status === 403 ? "forbidden" : status === 404 ? "not_found" : status === 503 ? "unavailable" : "failed";

export function AutomationSection({ jobId }: { jobId: string }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Phase>({ phase: "idle" });
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);

  async function load() {
    ctrl.current?.abort();
    const ac = new AbortController();
    ctrl.current = ac;
    setState({ phase: "loading" });
    try {
      const res = await fetch(`/api/admin/generations/automation?id=${encodeURIComponent(jobId)}`, { cache: "no-store", signal: ac.signal });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; automation?: AdminGenAutomation } | null;
      if (ac.signal.aborted) return;
      if (!res.ok || !json?.ok || !json.automation) { setState({ phase: "error", error: errorOf(res.status) }); return; }
      setState({ phase: "ready", automation: json.automation });
    } catch {
      if (!ac.signal.aborted) setState({ phase: "error", error: "failed" });
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && (state.phase === "idle" || state.phase === "error")) void load();
  }

  const loading = t("admin.genInspector.automation.loading");
  return (
    <section aria-labelledby="gi-auto" data-admin-automation>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 id="gi-auto" className="flex items-center gap-2 text-sm font-semibold">
          <Workflow size={15} className="text-muted" aria-hidden />{t("admin.genInspector.automation.title")}
        </h3>
        <button type="button" onClick={toggle} aria-expanded={open} aria-controls="gi-auto-body" data-automation-toggle
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-raised px-3 text-[13px] font-medium text-ink transition-colors hover:bg-raised/70">
          {open ? t("admin.genInspector.automation.hide") : t("admin.genInspector.automation.show")}
          <ChevronDown size={14} className={cn("transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>
      {open && (
        <div id="gi-auto-body" className="min-w-0">
          {(state.phase === "loading" || state.phase === "idle") && <Spinner label={loading} />}
          {state.phase === "error" && (
            <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">
              <p>{t(`admin.genInspector.automation.err.${state.error}`)}</p>
              {(state.error === "failed" || state.error === "unavailable") && (
                <button type="button" onClick={() => void load()}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-raised px-4 text-[13px] font-medium text-ink hover:bg-raised/70">
                  <RotateCw size={14} aria-hidden />{t("admin.genInspector.retry")}
                </button>
              )}
            </div>
          )}
          {state.phase === "ready" && state.automation.kind === "none" && (
            <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted" data-automation-empty>
              {t("admin.genInspector.automation.empty")}
            </p>
          )}
          {state.phase === "ready" && state.automation.kind !== "none" && (
            <div className="min-w-0 space-y-2" data-automation-kind={state.automation.kind}>
              <p className="text-[12px] text-muted">{t("admin.genInspector.automation.readOnly")}</p>
              <div className="min-w-0 overflow-x-auto">
                {state.automation.kind === "lifestyle"
                  ? <RunView run={state.automation.run} t={t} locale={locale} />
                  : <GsV2RunCard run={state.automation.run} locale={locale} open />}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
