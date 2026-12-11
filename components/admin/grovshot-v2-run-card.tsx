"use client";
import { useI18n } from "@/lib/i18n/provider";
import { formatDate } from "@/lib/utils";
import type { V2RunView } from "@/lib/server/grovshot-v2/admin";
import { GROVSHOT_V2_KEYS } from "@/lib/grovshot-v2/stages";
import { Badge } from "@/components/ui/badge";

/**
 * One GrovShot V2 (template pipeline) run's diagnostics, as Admin → GrovShot
 * → Silnik V2 shows it. Moved here verbatim from grovshot-v2-client.tsx
 * (V4.06) so a read-only view — the admin generation inspector's „Przebieg
 * automatyzacji” — can show the same run without pulling the tab's server
 * actions into its page. Same markup, same texts; grovshot-v2-client
 * imports it back.
 */

export const usdOf = (m: number | null | undefined) => (m === null || m === undefined ? "—" : `$${(m / 1_000_000).toFixed(m < 10_000 ? 5 : 3)}`);

export function GsV2RunCard({ run, locale, open }: { run: V2RunView; locale: string; open?: boolean }) {
  const { t } = useI18n();
  const usd = (m: number | null) => (m === null ? "—" : `$${(m / 1_000_000).toFixed(3)}`);
  const delivered = run.shots.filter((s) => s.state === "delivered").length;
  const tone = run.status === "ok" ? "success" : run.status === "partial" || run.status === "blocked" ? "warning"
    : run.status === "queued" || run.status === "running" ? "accent" : "danger";
  return (
    <details open={open} className="rounded-xl bg-raised px-3.5 py-2.5" data-gsv2-run={run.status}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-1.5 text-[12.5px]">
        <Badge tone={tone} dot>{t(`aicc.runs.status.${run.status}`)}</Badge>
        {run.kind === "grovshot_test" && <Badge tone="info">{t("aicc.runs.test")}</Badge>}
        <Badge tone="neutral">{t("aicc.runs.delivered", { n: delivered, of: run.planned ?? run.ordered })}</Badge>
        {run.recipe && <Badge tone={run.recipe === "base" ? "warning" : "neutral"}>{run.recipe === "base" ? t("aicc.gsv2.recipeBase") : run.recipe}</Badge>}
        {run.error && <code className="text-xs text-danger">{run.error}</code>}
        <span className="text-xs text-muted">{run.credits} kr. · {usd(run.costUsdMicros)}{run.costUnknown ? ` + ${t("aicc.exec.costUnknown")} ×${run.costUnknown}` : ""}</span>
        <span className="ml-auto text-xs text-faint">{formatDate(run.createdAt, locale)}{run.durationMs ? ` · ${(run.durationMs / 1000).toFixed(0)} s` : ""}</span>
      </summary>
      <div className="mt-2 space-y-2 text-xs">
        <p className="break-words text-muted">
          {run.engineVersion ?? "—"} · {GROVSHOT_V2_KEYS.map((k) => `${k.replace("grovshot_v2_", "")} v${run.versions[k] ?? "?"}`).join(" · ")}
        </p>
        <p className="flex flex-wrap gap-1">
          {run.mode && <Badge tone="info">{t(`aicc.gsv2.mode.${run.mode}`)}</Badge>}
          <Badge tone={run.knowledge ? "accent" : "neutral"} data-gsv2-run-knowledge={run.knowledge?.version ?? "none"}>
            {run.knowledge ? (run.knowledge.preview ? t("aicc.gsv2.runKnowledgePreview", { n: run.knowledge.rules }) : t("aicc.gsv2.runKnowledge", { v: run.knowledge.version, n: run.knowledge.rules })) : t("aicc.gsv2.runKnowledgeNone")}
          </Badge>
        </p>
        {run.notes.length > 0 && <p className="flex flex-wrap gap-1">{run.notes.map((n, i) => <Badge key={`${n}-${i}`} tone="neutral">{n}</Badge>)}</p>}
        {run.costByStage.some((c) => c.calls > 0 || c.usdMicros > 0 || c.unknown > 0) && (
          <div data-gsv2-costs>
            <p className="font-semibold">{t("aicc.gsv2.costs")}</p>
            <ul className="mt-1 grid gap-x-4 gap-y-0.5 text-muted sm:grid-cols-2">
              {run.costByStage.filter((c) => c.calls > 0 || c.usdMicros > 0 || c.unknown > 0).map((c) => (
                <li key={c.stage} className="break-words" data-gsv2-cost={c.stage}>
                  <span className="text-ink">{t(`aicc.gsv2.stage.${c.stage}`)}</span>{": "}
                  {t("aicc.gsv2.costRow", { cost: usdOf(c.usdMicros), calls: c.calls, input: c.input, output: c.output })}
                  {c.cached ? t("aicc.gsv2.costCached", { n: c.cached }) : ""}{c.unknown ? t("aicc.gsv2.usageUnknown", { n: c.unknown }) : ""}
                </li>
              ))}
            </ul>
          </div>
        )}
        {run.knowledgeUse.length > 0 && (
          <details data-gsv2-knowledge-use>
            <summary className="cursor-pointer font-semibold">{t("aicc.gsv2.knowledgeUse")}</summary>
            <ul className="mt-1 space-y-1.5">
              {run.knowledgeUse.map((k, i) => (
                <li key={`${k.stage}-${i}`}>
                  <span className="font-semibold text-ink">{k.stage}</span>
                  <span className="text-muted"> · {t("aicc.gsv2.knowledgeUseRow", { n: k.rules.length, chars: k.chars })}{k.dropped ? ` · ${t("aicc.gsv2.knowledgeDropped", { n: k.dropped })}` : ""}</span>
                  {k.rules.length > 0 && (
                    <ul className="mt-0.5 list-disc pl-4 text-muted">
                      {k.rules.map((r) => <li key={r.id} className="break-words">{r.correction ? "⟲ " : ""}{r.title} <span className="text-faint">({r.scope})</span></li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
        {run.preview && (run.preview.card || run.preview.plan) && (
          <details data-gsv2-preview>
            <summary className="cursor-pointer font-semibold">{t("aicc.gsv2.preview")}</summary>
            {run.preview.card && <Pre title={t("aicc.gsv2.previewCard")} text={run.preview.card} />}
            {run.preview.plan && <Pre title={t("aicc.gsv2.previewPlan")} text={run.preview.plan} />}
          </details>
        )}
        <p className="flex flex-wrap gap-1">
          {run.stages.map((s) => (
            <Badge key={s.name} tone={s.status === "succeeded" ? "success" : s.status === "failed" ? "danger" : "accent"}>
              {t(`aicc.gsv2.stage.${s.name}`)}{s.cached ? ` · ${t("aicc.gsv2.cached")}` : ""}{s.ms ? ` · ${(s.ms / 1000).toFixed(1)} s` : ""}
              {s.executor ? ` · ${s.executor}` : ""}{s.error ? ` · ${s.error}` : ""}
            </Badge>
          ))}
        </p>
        {run.shots.length > 0 && (
          <ol className="space-y-1">
            {run.shots.map((s) => (
              <li key={s.n} className="rounded-lg bg-sunken px-2.5 py-1.5" data-gsv2-shot={s.state}>
                <span className="font-semibold">#{s.n}</span>{" "}
                <span className={s.state === "delivered" ? "text-success" : s.state === "not_delivered" ? "text-danger" : "text-muted"}>
                  {t(`aicc.gsv2.shot.${s.state}`)}{s.reason ? ` (${s.reason})` : ""}
                </span>
                {s.charges > 0 && <span className="text-muted"> · {t("aicc.gsv2.charges", { n: s.charges, released: s.released })}</span>}
                {s.writes.map((w) => (
                  <span key={`w${w.round}`} className="block break-words pl-4 text-muted" data-gsv2-write={w.status}>
                    {t("aicc.gsv2.write", { n: w.round + 1 })}: {w.status}{w.amended ? ` · ${t("aicc.gsv2.amended")}` : ""}
                    {w.promptSha ? ` · ${w.promptSha.slice(0, 10)}` : ""} · {usd(w.costUsdMicros)}
                    {w.executor ? ` · ${w.executor}` : ""}{w.error ? ` · ${w.error}` : ""}
                  </span>
                ))}
                {s.rounds.map((r) => (
                  <span key={r.round} className="block break-words pl-4 text-muted">
                    {t("aicc.gsv2.round", { n: r.round + 1 })}: {r.decision ?? r.status} · {r.verdicts.join(", ") || "—"}
                    {r.rejecting.length ? ` · ✗ ${r.rejecting.join(", ")}` : ""}{r.retry ? ` · ${t("aicc.gsv2.retry")} ${r.retry}` : ""}
                    {r.reissued ? ` · ${t("aicc.gsv2.reissued", { n: r.reissued })}` : ""} · {usd(r.costUsdMicros)}
                    {r.executor ? ` · ${r.executor}` : ""}{r.error ? ` · ${r.error}` : ""}
                    {r.refs.length > 0 && (
                      <span className="block" data-gsv2-refs>
                        {t("aicc.gsv2.refs", { list: r.refs.map((x) => `${x.n}←#${x.photo}${x.role ? ` ${x.role}` : ""}`).join(", ") })}
                      </span>
                    )}
                  </span>
                ))}
                {s.writes.some((w) => w.blocks || w.prompt) && (
                  <details className="pl-4" data-gsv2-shot-preview>
                    <summary className="cursor-pointer text-muted">{t("aicc.gsv2.preview")}</summary>
                    {s.writes.map((w) => (
                      <div key={`p${w.round}`}>
                        {w.blocks && <Pre title={`${t("aicc.gsv2.previewBlocks")} · ${t("aicc.gsv2.write", { n: w.round + 1 })}`} text={Object.entries(w.blocks).map(([k, v]) => `[${k}]\n${v}`).join("\n\n")} />}
                        {w.prompt && <Pre title={`${t("aicc.gsv2.previewPrompt")} · ${t("aicc.gsv2.write", { n: w.round + 1 })}`} text={w.prompt} />}
                      </div>
                    ))}
                  </details>
                )}
              </li>
            ))}
          </ol>
        )}
        {run.results.length > 0 && (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5" data-gsv2-results>
            {run.results.map((u) => (
              // eslint-disable-next-line @next/next/no-img-element
              <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt="" className="aspect-square w-full rounded-lg object-cover ring-1 ring-line" /></a>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

function Pre({ title, text }: { title: string; text: string }) {
  return (
    <div className="mt-2 min-w-0">
      <p className="mb-1 text-[11px] font-semibold text-muted">{title}</p>
      <pre className="thin-scroll max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-sunken p-2.5 font-mono text-[11px] leading-relaxed">{text}</pre>
    </div>
  );
}
