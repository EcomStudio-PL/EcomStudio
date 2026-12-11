"use client";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils";
import type { ShotRunView } from "@/lib/server/grovshot-shot/admin";

/**
 * One GrovShot (lifestyle engine) order's run, as Admin → GrovShot → Jakość
 * shows it. Moved here verbatim from grovshot-shot-client.tsx (V4.06) so a
 * read-only view — the admin generation inspector's „Przebieg automatyzacji”
 * — can show the same run without pulling the panel's server actions into
 * its page. Same markup, same texts; grovshot-shot-client imports it back.
 */

export type T = (key: string, values?: Record<string, string | number>) => string;
export const usd = (m: number | null | undefined) => (m === null || m === undefined ? "—" : `$${(m / 1_000_000).toFixed(4)}`);
export const pre = "whitespace-pre-wrap break-words rounded-lg bg-raised p-3 text-xs leading-relaxed";

export function RunView({ run, t, locale }: { run: ShotRunView; t: T; locale: string }) {
  const steps = ["card", "plan", "product", "scenes", "image"] as const;
  const byStep = (st: string) => run.calls.filter((c) => c.step === st);
  const sum = (xs: { costMicros: number | null }[]) => xs.reduce((a, c) => a + (c.costMicros ?? 0), 0);
  return (
    <section className="space-y-4 rounded-xl border border-border p-4 text-xs" data-gss-run={run.id} data-status={run.orderStatus}>
      <p className="text-sm font-semibold">
        {t("gss.run.title")} <code>{run.id.slice(0, 8)}</code> · <Badge tone={run.orderStatus === "gotowe" ? "success" : run.orderStatus === "nieudane" ? "danger" : run.orderStatus === "czesciowo_gotowe" ? "warning" : "info"} dot>{t(`gss.status.${run.orderStatus}`)}</Badge>
      </p>
      <p className="text-muted">{formatDate(run.createdAt, locale)} · {t("gss.run.meta", { kb: run.input.kbVersion ?? "?", engine: run.input.engineVersion ?? "?", mode: run.input.testMode ?? "—", cost: usd(run.apiCostMicros), unknown: run.costUnknown })}{run.error ? ` · ${t("gss.run.error")}: ${run.error}` : ""}</p>

      <details open><summary className="cursor-pointer font-semibold">1. {t("gss.run.input")}</summary>
        <div className="mt-2 flex flex-wrap gap-2">{run.input.photos.map((p) => (
          <span key={p.n} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {p.url ? <img src={p.url} alt="" className="size-16 rounded-lg object-cover" /> : null}
            <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[10px] text-white">Z{p.n}</span>
          </span>))}</div>
        <p className="mt-2">{run.input.shots} × {run.input.aspectRatio} · {run.input.resolution}</p>
        <p className={pre}>{run.input.description}</p>
        {run.input.notes && <p className={pre}>{run.input.notes}</p>}
        {run.input.userPlan ? <pre className={pre}>{JSON.stringify(run.input.userPlan, null, 2)}</pre> : null}
      </details>
      <details><summary className="cursor-pointer font-semibold">2. {t("gss.run.card")}{run.card.errors.length ? ` (${run.card.errors.length} ⚠)` : ""}</summary>
        {run.card.errors.length > 0 && <ul className="list-disc pl-5 text-warning">{run.card.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
        <pre className={pre}>{JSON.stringify(run.card.value, null, 2)}</pre>
      </details>
      <details><summary className="cursor-pointer font-semibold">3. {t("gss.run.plan")}{run.plan.errors.length ? ` (${run.plan.errors.length} ⚠)` : ""}</summary>
        {run.plan.errors.length > 0 && <ul className="list-disc pl-5 text-warning">{run.plan.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
        {run.plan.conflicts ? <pre className={pre}>{JSON.stringify(run.plan.conflicts, null, 2)}</pre> : null}
        <pre className={pre}>{JSON.stringify(run.plan.shots, null, 2)}</pre>
      </details>
      <details><summary className="cursor-pointer font-semibold">4. {t("gss.run.modules")}</summary>
        <pre className={pre}>{JSON.stringify(run.product, null, 2)}</pre>
        <pre className={pre}>{JSON.stringify(run.scenes, null, 2)}</pre>
      </details>
      <details open><summary className="cursor-pointer font-semibold">5. {t("gss.run.prompts", { n: run.prompts.length })}</summary>
        {run.prompts.map((p) => (
          <div key={p.numer} className="mt-2">
            <p className="font-semibold">#{p.numer} · {p.pattern} · {t("gss.run.footer")}: {p.footer} · {t("gss.run.refs")}: {p.references.map((n, i) => `${i + 1}=Z${n}`).join(", ")} · <code>{p.sha256.slice(0, 10)}</code></p>
            <p className={pre}>{p.text}</p>
          </div>
        ))}
      </details>
      <details><summary className="cursor-pointer font-semibold">6. {t("gss.run.calls", { n: run.calls.length })}</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead><tr className="text-muted"><th>{t("gss.run.c.step")}</th><th>{t("gss.run.c.model")}</th><th>{t("gss.run.c.tokens")}</th><th>{t("gss.run.c.cache")}</th><th>{t("gss.run.c.ms")}</th><th>{t("gss.run.c.cost")}</th><th>{t("gss.run.c.status")}</th><th>{t("gss.run.c.limits")}</th></tr></thead>
            <tbody>{run.calls.map((c, i) => (
              <tr key={i} className="border-t border-border">
                <td>{c.step}#{c.item}{c.feedback ? " ↻" : ""}</td><td>{c.model}</td><td>{c.inTokens ?? "—"}/{c.outTokens ?? "—"}</td>
                <td>{c.cached ?? 0}/{c.cacheWrite ?? 0}</td><td>{c.ms ?? "—"}</td><td>{c.costBasis === "unknown" ? "UNKNOWN" : usd(c.costMicros)}</td>
                <td>{c.error ?? c.status}</td><td>{c.rateLimits ? Object.entries(c.rateLimits).map(([k, v]) => `${k}:${v}`).join(" ") : ""}</td>
              </tr>))}</tbody>
          </table>
        </div>
      </details>
      <details open><summary className="cursor-pointer font-semibold">7. {t("gss.run.images")}</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">{run.shots.map((sh) => (
          <div key={sh.numer} className="space-y-1">
            <p className="font-semibold">#{sh.numer} · {sh.state ? t(`gss.shot.${sh.state}`) : t("gss.shot.waiting")}{sh.reason ? ` (${sh.reason})` : ""}</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {sh.imageUrl ? <a href={sh.imageUrl} target="_blank" rel="noreferrer"><img src={sh.imageUrl} alt="" className="w-full rounded-lg" /></a> : null}
            {sh.rounds.map((r, i) => <p key={i} className="text-muted">{t("gss.run.attempt", { n: i + 1 })}: {String(r.ok ? "ok" : r.error ?? r.error_code ?? r.status)} · {String(r.width ?? "?")}×{String(r.height ?? "?")} · {usd(Number(r.cost_usd_micros) || 0)} · {String(r.ms ?? r.duration_ms ?? "—")} ms</p>)}
          </div>))}</div>
      </details>
      <details><summary className="cursor-pointer font-semibold">8. {t("gss.run.queue")}</summary>
        <pre className={pre}>{JSON.stringify(run.progress, null, 2)}</pre>
      </details>
      <details open><summary className="cursor-pointer font-semibold">9. {t("gss.run.costs")}</summary>
        <ul className="mt-2 space-y-1">{steps.map((st) => {
          const cs = byStep(st);
          return <li key={st}>{t(`gss.run.step.${st}`)}: {cs.length} · {usd(sum(cs))} · {cs.reduce((a, c) => a + (c.ms ?? 0), 0)} ms</li>;
        })}</ul>
      </details>
    </section>
  );
}
