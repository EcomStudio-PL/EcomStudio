"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useI18n } from "@/lib/i18n/provider";
import type { AdminGenerationDetails } from "@/lib/admin-generation-types";

/** The dialog, its sections and the lightbox load on the FIRST open only — the list ships none of it. */
const InspectorView = dynamic(() => import("./generation-inspector-view").then((m) => m.InspectorView), { ssr: false });

/**
 * GENERACJE → SZCZEGÓŁY (V4.05). The admin opens any row and sees what the
 * job produced, what it was made from and — for „Stwórz zdjęcie” only — the
 * prompt the customer typed.
 *
 * NOTHING ENTERS THE URL. GA4 reports page locations on this surface, so the
 * open record lives in `history.state` only (`pushState(state, "")` without a
 * URL): browser Back closes the lightbox, then the dialog, and returns to the
 * same list, filters and page — the address bar never changes.
 *
 * NOTHING IS KEPT. The details sit in memory while the dialog is open; no
 * localStorage, no cache (`no-store` both ways). Switching records aborts the
 * previous request and ignores any answer that is not for the record on
 * screen; a 401/403 clears everything and lets the admin layout re-check.
 */

export type Phase =
  | { id: string; phase: "loading" }
  | { id: string; phase: "ready"; details: AdminGenerationDetails; loadedAt: number }
  | { id: string; phase: "error"; error: "not_found" | "forbidden" | "unavailable" | "failed" };
export type Box = { list: "outputs" | "references"; index: number };
type HistoryMark = { gbi?: { gen?: string; img?: Box } } | null;

/** Tokens live 15 minutes; refresh before they can expire under the admin's eyes. */
const STALE_MS = 13 * 60 * 1000;

/** What this inspector left in history.state (nothing else is ever read from it). */
const mark = (): HistoryMark => (typeof window !== "undefined" ? window.history.state as HistoryMark : null);

const OpenContext = createContext<((id: string, trigger: HTMLElement | null) => void) | null>(null);

/** The product cell of a row: a real button, so the row is reachable by keyboard. */
export function GenerationOpenButton({ id, label }: { id: string; label: string }) {
  const open = useContext(OpenContext);
  const { t } = useI18n();
  return (
    <button type="button" data-gen-open={id} aria-haspopup="dialog"
      onClick={(e) => open?.(id, e.currentTarget)}
      className="max-w-full rounded text-left font-medium text-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent2">
      {label}
      <span className="sr-only"> — {t("admin.genInspector.openHint")}</span>
    </button>
  );
}

export function GenerationInspector({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const [state, setState] = useState<Phase | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const stateRef = useRef<Phase | null>(null);
  stateRef.current = state;
  const boxRef = useRef<Box | null>(null);
  boxRef.current = box;
  const abortRef = useRef<AbortController | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async (id: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setState({ id, phase: "loading" });
    try {
      const res = await fetch(`/api/admin/generations/details?id=${encodeURIComponent(id)}`, {
        signal: ac.signal, cache: "no-store", credentials: "same-origin",
      });
      if (ac.signal.aborted) return;
      if (res.status === 401 || res.status === 403) {
        setBox(null);
        setState({ id, phase: "error", error: "forbidden" });
        // The session or the role is gone: let the admin layout decide again.
        routerRef.current.refresh();
        return;
      }
      const json = await res.json().catch(() => null) as { ok?: boolean; details?: AdminGenerationDetails } | null;
      if (ac.signal.aborted) return;
      if (res.status === 404) { setState({ id, phase: "error", error: "not_found" }); return; }
      if (res.status === 503) { setState({ id, phase: "error", error: "unavailable" }); return; }
      if (!res.ok || !json?.ok || !json.details || json.details.id !== id) {
        setState({ id, phase: "error", error: "failed" });
        return;
      }
      const details = json.details;
      setState((cur) => (cur && cur.id === id ? { id, phase: "ready", details, loadedAt: Date.now() } : cur));
    } catch {
      if (ac.signal.aborted) return;
      setState((cur) => (cur && cur.id === id ? { id, phase: "error", error: "failed" } : cur));
    }
  }, []);

  const finishClose = useCallback(() => {
    abortRef.current?.abort();
    setBox(null);
    setState(null);
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (trigger?.isConnected) trigger.focus();
  }, []);

  const open = useCallback((id: string, trigger: HTMLElement | null) => {
    triggerRef.current = trigger;
    // No URL argument: the address (and so analytics) never sees the record.
    if (mark()?.gbi) window.history.replaceState({ gbi: { gen: id } }, "");
    else window.history.pushState({ gbi: { gen: id } }, "");
    setBox(null);
    void load(id);
  }, [load]);

  const close = useCallback(() => {
    if (mark()?.gbi) window.history.back();
    else finishClose();
  }, [finishClose]);

  const openBox = useCallback(async (next: Box) => {
    const cur = stateRef.current;
    if (!cur || cur.phase !== "ready") return;
    if (Date.now() - cur.loadedAt > STALE_MS) await load(cur.id);
    window.history.pushState({ gbi: { gen: cur.id, img: next } }, "");
    setBox(next);
  }, [load]);

  const moveBox = useCallback((index: number) => {
    const cur = stateRef.current;
    const b = boxRef.current;
    if (!cur || !b) return;
    const next = { list: b.list, index };
    window.history.replaceState({ gbi: { gen: cur.id, img: next } }, "");
    setBox(next);
  }, []);

  const closeBox = useCallback(() => {
    if (mark()?.gbi?.img) window.history.back();
    else setBox(null);
  }, []);

  // Back / Forward drive the dialog and the lightbox. Registered ONCE: the
  // handlers are read through refs, so a re-render can never re-run this
  // (which would clear the history mark or abort a request in flight).
  const loadRef = useRef(load);
  loadRef.current = load;
  const finishRef = useRef(finishClose);
  finishRef.current = finishClose;
  useEffect(() => {
    // A reload keeps history.state: start clean rather than with a stale mark.
    if (mark()?.gbi) window.history.replaceState({}, "");
    const onPop = (e: PopStateEvent) => {
      const g = (e.state as HistoryMark)?.gbi;
      if (!g?.gen) { finishRef.current(); return; }
      if (!stateRef.current || stateRef.current.id !== g.gen) void loadRef.current(g.gen);
      setBox(g.img ?? null);
    };
    window.addEventListener("popstate", onPop);
    return () => { window.removeEventListener("popstate", onPop); abortRef.current?.abort(); };
  }, []);

  // Escape, focus trap, scroll lock — while the dialog (not the lightbox) is on top.
  const isOpen = state !== null;
  useEffect(() => {
    if (!isOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (boxRef.current) return;
      if (e.key === "Escape") { e.preventDefault(); close(); return; }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const f = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(
        "button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"));
      if (f.length === 0) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [isOpen, close]);

  // A click anywhere on a row opens it — except on something that is itself an action.
  const onRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest("a, button, input, select, textarea, label, [role='button']")) return;
    if (window.getSelection()?.toString()) return;
    const btn = target.closest("tr, li")?.querySelector<HTMLElement>("[data-gen-open]");
    if (btn?.dataset.genOpen) open(btn.dataset.genOpen, btn);
  };


  return (
    <OpenContext.Provider value={open}>
      <div onClick={onRowClick} className="[&_tbody_tr]:cursor-pointer [&_ul>li]:cursor-pointer">
        {children}
      </div>
      {state && (
        <InspectorView state={state} box={box} dialogRef={dialogRef} closeRef={closeRef}
          onClose={close} onRetry={(id) => void load(id)} onOpenBox={(b) => void openBox(b)}
          onMoveBox={moveBox} onCloseBox={closeBox} />
      )}
    </OpenContext.Provider>
  );
}
