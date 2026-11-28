import Link from "next/link";
import { STATELESS_TOOL_KEYS } from "@/lib/ai/prompt-variables";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { getDictionary } from "@/lib/i18n/server";
import { makeT } from "@/lib/i18n/t";
import { getAvailabilityMap } from "@/lib/server/feature-availability";
import { readToolReadiness } from "@/lib/server/tool-readiness";
import { notReady, readinessCause } from "@/lib/tool-readiness-admin";
import {
  MODEL_ASSIGNMENT_RUNTIME, PHOTO_TOOL_KEYS, isAiToolKey, readBillingServices, readPickableModels, readPromptHistory, readToolRegistry,
  LEGACY_TAB, readWorkflowHistory, toolHasPromptEngine, toolSupportsWorkflow, toolTabs, type ToolTab,
} from "@/lib/services/ai-tools";
import { getCurrentWorkspace } from "@/lib/services/workspace";
import { readEngineAnalytics, readEngineRuns } from "@/lib/services/ai-engine-analytics";
import { TOOL_VARIABLES } from "@/lib/ai/prompt-variables";
import { MIN_SAMPLE } from "@/lib/ai/knowledge-ranking";
import { getUsableModels } from "@/lib/ai/router";
import { readOneToolEconomics, readUsageHistory } from "@/lib/services/api-economics";
import { readExecutionSummary, readToolApiPath } from "@/lib/server/tool-api-path";
import { ExecutionPathCard } from "@/components/admin/tool-api-path";
import { ToolEconomicsPanel, UsageHistoryList } from "@/components/admin/api-economics";
import { billingFrom } from "@/lib/images/pricing";
import { STATUS_TONE } from "@/lib/status-tone";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ToolConfigForm } from "@/components/admin/tool-basics";
import { ToolSearchTagsForm } from "@/components/admin/tool-search-tags";
import { PromptDraftProvider, ToolPromptEditor, ToolPromptHistory } from "@/components/admin/tool-prompt";
import { withKeyStates } from "@/lib/server/prompt-vault-admin";
import { ToolModelPicker } from "@/components/admin/tool-models";
import { KnowledgeImport, KnowledgeReview, ToolKnowledge, type ReviewItem } from "@/components/admin/tool-knowledge";
import { WorkflowBuilder } from "@/components/admin/workflow-builder";
import { WorkflowTestPanel } from "@/components/admin/workflow-test";
import { ToolTabs } from "@/components/admin/tool-tabs";
import { EngineDryRun, KnowledgeStrategyForm } from "@/components/admin/engine-panels";
import { RelativeTime } from "@/components/ui/relative-time";
import { formatDate } from "@/lib/utils";
import { readPhotoToolUnit } from "@/lib/server/photo-tool-admin";
import { PhotoToolEconomicsCard } from "@/components/admin/photo-tool-economics";
import { AiBackgroundPresetsEditor } from "@/components/admin/ai-background-presets";
import { parsePresets } from "@/lib/images/ai-background-presets";
import type { PhotoToolSlug } from "@/lib/images/tools";
import { readThumbnailAdmin } from "@/lib/server/thumbnail/admin";
import { ThumbnailDiagnosticsCard, ThumbnailEconomics, ThumbnailPathCard, ThumbnailReadiness, ThumbnailRuns } from "@/components/admin/thumbnail-panel";
import { readThumbnailDiagnostics } from "@/lib/server/thumbnail/diagnostics";
import { ThumbnailPromptApproval, ThumbnailSettingsForm } from "@/components/admin/thumbnail-settings";
import { THUMBNAIL_TOOL_KEY } from "@/lib/thumbnail/config";
import { ToolGuideSection } from "@/components/admin/tool-guide-section";
import { isGuideTool } from "@/lib/tool-guides";
import { readSmartPromptAdmin } from "@/lib/server/smart-prompt-admin";
import { SmartPromptAdminCard } from "@/components/admin/smart-prompt-panel";
import { GrovshotV2Tab } from "@/components/admin/grovshot-v2-tab";
import { GrovshotShotTab } from "@/components/admin/grovshot-shot-tab";

export const dynamic = "force-dynamic";

/**
 * ONE TOOL, ONE WORKSPACE.
 *
 * Tabs are URL state, not component state: an operator can link a colleague
 * straight to the engine of a tool, the back button behaves, and each tab
 * fetches only what it needs instead of every tab paying for the heaviest one.
 */

const WINDOWS = [7, 30, 90] as const;

export default async function ToolWorkspace({ params, searchParams }: {
  params: Promise<{ tool: string }>;
  searchParams: Promise<{ tab?: string; diag?: string; stage?: string }>;
}) {
  const { tool } = await params;
  const { tab: tabParam, diag, stage } = await searchParams;
  if (!isAiToolKey(tool)) notFound();

  const supabase = await createClient();
  const { dict, locale } = await getDictionary();
  const t = makeT(dict);

  // Whether the tool can actually run — read beside the switchboard, not after it.
  const readinessP = readToolReadiness(supabase);
  const availability = await getAvailabilityMap(supabase);
  const registry = await readToolRegistry(supabase, availability);
  const row = registry.find((r) => r.key === tool);
  if (!row) notFound();
  const readiness = (await readinessP)[row.key] ?? null;

  const tabs = toolTabs(row);
  // Old links (?tab=economics / ?tab=history) land on the tab that now holds them.
  const wanted = LEGACY_TAB[tabParam ?? ""] ?? tabParam ?? "";
  const tab: ToolTab = (tabs as string[]).includes(wanted) ? (wanted as ToolTab) : tabs[0];

  // The stored values are what the form must round-trip — the registry row
  // carries them, so no second read of `ai_tools` is needed.
  const config = {
    toolKey: row.key,
    engineMode: row.engineMode,
    serviceSlug: row.serviceSlug,
    allowModelChoice: row.allowModelChoice,
    fallbackEnabled: row.fallbackEnabled,
    timeoutMs: row.timeoutMs,
    maxAttempts: row.maxAttempts,
    notes: row.notes,
  };

  return (
    <div>
      <div className="mb-4">
        <Link href="/admin/ai" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
          <ArrowLeft size={14} aria-hidden /> {t("aicc.tools.title")}
        </Link>
      </div>

      <PageHeader
        overline={t(`aicc.category.${row.category}`)}
        title={t(row.nameKey)}
        sub={row.path ? row.path : undefined}
        action={
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge tone={STATUS_TONE[row.status]} dot>
              {t(`featAdm.status.${row.status}`)}
            </Badge>
            {notReady(readiness) && (
              <span data-readiness={readiness.state} title={readinessCause(readiness, t)}>
                <Badge tone={row.status === "ACTIVE" ? "warning" : "neutral"}>
                  {t(`aicc.panel.readiness.badge.${readiness.state}`)}
                </Badge>
              </span>
            )}
            <Badge tone={row.engineMode === "off" ? "neutral" : "accent"}>
              {t(`aicc.engine.${row.engineMode}`)}
            </Badge>
            {toolSupportsWorkflow(row.key) && (
              <Badge tone={row.workflowEnabled ? "accent" : "neutral"}>
                {t("aicc.wf2.badge")} {row.workflowEnabled ? t("aicc.wf2.on") : t("aicc.wf2.off")}
              </Badge>
            )}
          </span>
        }
      />

      <ToolTabs toolKey={row.key} tabs={tabs} active={tab} label={t("aicc.tabsLabel")} t={t} />

      {tab === "basics" && <BasicsTab supabase={supabase} t={t} row={row} config={config} locale={locale} />}
      {tab === "engine" && <EngineTab supabase={supabase} t={t} row={row} config={config} locale={locale} />}
      {tab === "workflow" && <WorkflowTab supabase={supabase} t={t} row={row} locale={locale} />}
      {tab === "models" && <ModelsTab supabase={supabase} t={t} row={row} config={config} locale={locale} diag={diag} />}
      {tab === "knowledge" && <KnowledgeTab supabase={supabase} t={t} row={row} locale={locale} />}
      {tab === "engine_v2" && row.key === "prompts" && <GrovshotV2Tab supabase={supabase} t={t} locale={locale} stage={stage} />}
      {tab === "shot_kb" && row.key === "prompts" && <GrovshotShotTab supabase={supabase} t={t} view="kb" />}
      {tab === "shot_tests" && row.key === "prompts" && <GrovshotShotTab supabase={supabase} t={t} view="tests" />}
      {tab === "shot_quality" && row.key === "prompts" && <GrovshotShotTab supabase={supabase} t={t} view="quality" />}
      {tab === "shot_orders" && row.key === "prompts" && <GrovshotShotTab supabase={supabase} t={t} view="orders" />}
      {tab === "shot_versions" && row.key === "prompts" && <GrovshotShotTab supabase={supabase} t={t} view="versions" />}
      {tab === "guide" && isGuideTool(row.key) && <ToolGuideSection tool={row.key} supabase={supabase} />}
    </div>
  );
}

type Ctx = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  t: (key: string, values?: Record<string, string | number>) => string;
  row: Awaited<ReturnType<typeof readToolRegistry>>[number];
};
type WithConfig = Ctx & { config: Parameters<typeof ToolConfigForm>[0]["initial"] };

/* ── PODSTAWOWE ───────────────────────────────────────────────────────────*/

async function BasicsTab({ supabase, t, row, config, locale }: WithConfig & { locale: string }) {
  const [services, presets, thumb, smart] = await Promise.all([
    readBillingServices(supabase),
    // "Dodaj tło AI" scenes: a private row, readable here because the viewer
    // is an admin (settings_admin_write is FOR ALL).
    row.key === "tool_ai_background"
      ? supabase.from("app_settings").select("value").eq("key", "ai_background_presets").maybeSingle()
          .then(({ data }) => parsePresets(data?.value))
      : Promise.resolve(null),
    row.key === THUMBNAIL_TOOL_KEY ? readThumbnailAdmin(supabase) : Promise.resolve(null),
    // Inteligentny prompt lives in the generator's "Twój prompt" field.
    row.key === "generator" ? readSmartPromptAdmin(supabase) : Promise.resolve(null),
  ]);

  return (
    <div className="space-y-4">
    {thumb && (
      // MINIATURKA — what blocks a customer run, and the operator's settings
      // (the price is in Admin → Usługi, the prompt on the Silnik tab).
      <div className="grid gap-4 [&>*]:min-w-0 lg:grid-cols-[320px_1fr]" data-thumbnail-admin>
        <Card className="p-5">
          <CardHeader title={t("aicc.thumb.readiness")} sub={t("aicc.thumb.readinessSub")} />
          <div className="pt-4"><ThumbnailReadiness data={thumb} t={t} /></div>
        </Card>
        <Card className="p-5">
          <CardHeader title={t("aicc.thumb.settings")} sub={t("aicc.thumb.settingsSub")} />
          <div className="pt-4">
            {thumb.state.config
              ? <ThumbnailSettingsForm initial={{
                  model: thumb.state.config.model, size: thumb.state.config.size, quality: thumb.state.config.quality,
                  maxPhotos: thumb.state.config.maxPhotos, timeoutMs: thumb.state.config.timeoutMs,
                  finish: thumb.state.config.finish, tokenPrices: thumb.state.config.tokenPrices,
                }} />
              : <p className="text-[13px] text-muted">{t("thumb.blocker.config_unreadable")}</p>}
          </div>
        </Card>
      </div>
    )}
    {smart && <SmartPromptAdminCard data={smart} t={t} locale={locale} />}
    <div className="grid gap-4 [&>*]:min-w-0 lg:grid-cols-[1fr_320px]">
      <Card className="p-5">
        {!toolHasPromptEngine(row.key) && (
          <p className="mb-4 rounded-xl bg-raised px-4 py-3 text-[13px] text-muted" data-no-ai>
            {t(noEngineKey(row.key, row.category))}
          </p>
        )}
        <ToolConfigForm section="basics" initial={config} services={services} />
        {/* Search metadata only — never on the customer's card, never to AI. */}
        <div className="mt-6 border-t border-line pt-5">
          <ToolSearchTagsForm toolKey={row.key} initial={row.searchTags} />
        </div>
        {presets && (
          <div className="mt-6 border-t border-line pt-5">
            <p className="text-[13px] font-semibold">{t("aicc.presets.title")}</p>
            <p className="mb-3 mt-0.5 text-xs text-muted">{t("aicc.presets.sub")}</p>
            <AiBackgroundPresetsEditor initial={presets} />
          </div>
        )}
      </Card>

      <Card className="p-5">
        <p className="overline mb-3 text-[9.5px]">{t("aicc.basics.identity")}</p>
        <dl className="space-y-2.5 text-[13px]">
          <Fact label={t("aicc.basics.key")} value={<code className="font-mono text-xs">{row.key}</code>} />
          <Fact label={t("aicc.basics.route")} value={row.path || "—"} />
          <Fact label={t("common.category")} value={t(`aicc.category.${row.category}`)} />
          <Fact label={t("common.status")} value={t(`featAdm.status.${row.status}`)} />
          <Fact label={t("aicc.basics.menu")}
            value={row.hiddenFromMenu ? t("aicc.basics.hidden") : t("aicc.basics.visible")} />
        </dl>
        {/*
          Status and visibility are NOT edited here. They belong to the
          availability switchboard that the customer menu and the route guards
          read, and it is edited in one place — this tool's row on the
          Narzędzia i silniki screen, opened by this link. A second switch
          would be a way for two screens to disagree about whether a tool is live.
        */}
        <Link href={`/admin/ai?tool=${row.key}`}
          className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-semibold text-accent hover:opacity-75">
          {t("aicc.basics.editStatus")} <ExternalLink size={13} aria-hidden />
        </Link>
      </Card>
    </div>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 text-right font-medium">{value}</dd>
    </div>
  );
}

/* ── SILNIK ───────────────────────────────────────────────────────────────*/

/** What a tool without a prompt engine says instead of an empty editor. */
function noEngineKey(key: string, category: string): string {
  if (key === "video") return "aicc.engine.noEngineVideo";
  return category === "local" ? "aicc.engine.noAi" : "aicc.engine.noPrompt";
}

function Section({ n, title, sub, children }: { n: number; title: string; sub?: string; children: React.ReactNode }) {
  return (
    <Card className="p-4 sm:p-5" data-engine-section={n}>
      <CardHeader title={`${n}. ${title}`} sub={sub} />
      <div className="pt-4">{children}</div>
    </Card>
  );
}

/**
 * THE ENGINE, IN SIX NUMBERED SECTIONS: 1 mode · 2 prompt / workflow ·
 * 3 variables · 4 execution · 5 test · 6 versions. Models, prices and
 * providers stay on their own tab ("Modele, API i koszty").
 */
async function EngineTab({ supabase, t, row, config, locale }: WithConfig & { locale: string }) {
  if (!toolHasPromptEngine(row.key)) {
    return (
      <Card className="p-5">
        <p className="text-[13px] text-muted" data-no-ai>{t(noEngineKey(row.key, row.category))}</p>
      </Card>
    );
  }
  const supportsWorkflow = toolSupportsWorkflow(row.key);
  const [versions, thumb] = await Promise.all([
    readPromptHistory(supabase, row.key).then((h) => withKeyStates(supabase, h)),
    row.key === THUMBNAIL_TOOL_KEY ? readThumbnailAdmin(supabase) : Promise.resolve(null),
  ]);
  const defs = TOOL_VARIABLES[row.key] ?? [];

  return (
    <PromptDraftProvider>
      <div className="space-y-4">
        {supportsWorkflow && row.workflowEnabled && (
          <p className="rounded-xl border border-accent/30 bg-accent/5 px-4 py-3 text-[13px]" data-workflow-overrides>
            {t("aicc.wf2.engineNote")}{" "}
            <Link href={`/admin/ai/${row.key}?tab=workflow`} className="font-semibold text-accent hover:underline">{t("aicc.exec.openEditor")}</Link>
          </p>
        )}
        <Section n={1} title={t("aicc.sec.mode")} sub={t("aicc.sec.modeSub")}>
          <ToolConfigForm section="engine" part="mode" initial={config} services={[]} />
        </Section>

        <Section n={2} title={t("aicc.sec.prompt")} sub={t("aicc.sec.promptSub")}>
          <ToolPromptEditor toolKey={row.key} versions={versions} locale={locale}
            hasEngine={row.engineMode === "grovbase" || row.engineMode === "hybrid"} />
          {thumb && (
            // MINIATURKA: the published text runs only if it is the release
            // reference or an operator approved exactly this version.
            <div className="mt-5 border-t border-line pt-5">
              <p className="mb-3 text-[13px] font-semibold">{t("aicc.thumb.promptTitle")}</p>
              <ThumbnailPromptApproval
                published={thumb.state.prompt ? {
                  version: thumb.state.prompt.version, sha256: thumb.state.prompt.sha256,
                  approved: thumb.state.prompt.approved, approvedBy: thumb.state.prompt.approvedBy,
                } : null}
                referenceSha256={thumb.referenceSha256}
                approval={thumb.state.config?.approvedPrompt
                  ? { version: thumb.state.config.approvedPrompt.version, approvedAt: thumb.state.config.approvedPrompt.approvedAt }
                  : null}
              />
            </div>
          )}
        </Section>

        <Section n={3} title={t("aicc.sec.variables")} sub={t("aicc.vars.syntax")}>
          <ul className="divide-y divide-line rounded-xl bg-raised" data-variable-list>
            {defs.map((d) => (
              <li key={d.key} className="flex flex-col gap-1 px-3.5 py-2.5 sm:flex-row sm:items-baseline sm:gap-3">
                <code className="shrink-0 font-mono text-[12px] font-semibold">{`{{${d.key}}}`}</code>
                <span className="min-w-0 flex-1 text-xs text-muted">{t(`aicc.var.${d.key}`)}</span>
                <span className="flex shrink-0 flex-wrap gap-1">
                  <Badge tone={d.source === "customer" || d.source === "product" ? "info" : d.source === "system" ? "neutral" : "accent"}>
                    {t(`aicc.vars.source.${d.source}`)}
                  </Badge>
                  {d.costly && <Badge tone="warning">{t("aicc.vars.costly")}</Badge>}
                </span>
              </li>
            ))}
          </ul>
          {supportsWorkflow && <p className="mt-3 text-xs text-faint">{t("aicc.wf2.varsNote")}</p>}
        </Section>

        <Section n={4} title={t("aicc.sec.execution")} sub={t("aicc.engine.sub")}>
          <div className="space-y-6">
            <ToolConfigForm section="engine" part="execution" initial={config} services={[]} />
            {/* A stateless tool (Retusz) never selects examples — no strategy. */}
            {!STATELESS_TOOL_KEYS.has(row.key) && <KnowledgeStrategyForm toolKey={row.key} initial={row.knowledgeStrategy ?? "proven"} />}
          </div>
        </Section>

        <Section n={5} title={t("aicc.sec.test")} sub={t("aicc.sec.testSub")}>
          <EngineDryRun toolKey={row.key} toolPath={row.path} />
        </Section>

        <Section n={6} title={t("aicc.sec.versions")} sub={t("aicc.sec.versionsSub")}>
          <ToolPromptHistory versions={versions} locale={locale} />
          {supportsWorkflow && <p className="mt-3 text-xs text-faint">{t("aicc.wf2.historyElsewhere")}</p>}
        </Section>
      </div>
    </PromptDraftProvider>
  );
}

/* ── WORKFLOW ─────────────────────────────────────────────────────────────*/

async function WorkflowTab({ supabase, t, row, locale }: Ctx & { locale: string }) {
  if (!toolSupportsWorkflow(row.key)) {
    return (
      <Card className="p-5">
        <p className="text-[13px] text-muted" data-workflow-unsupported>{t("aicc.wf2.unsupported")}</p>
      </Card>
    );
  }
  const { data: { user } } = await supabase.auth.getUser();
  const [versions, usable, workspace] = await Promise.all([
    readWorkflowHistory(supabase, row.key),
    getUsableModels(supabase),
    user ? getCurrentWorkspace(supabase, user.id) : Promise.resolve(null),
  ]);
  const imageModels = usable.map((m) => ({
    id: m.id, name: m.display_name || m.name, refs: m.capabilities_ui.supportsReferenceImages,
  }));
  return (
    <div className="space-y-4">
      <Section n={1} title={t("aicc.wf2.title")} sub={t("aicc.wf2.sub")}>
        <WorkflowBuilder toolKey={row.key} versions={versions} models={imageModels}
          locale={locale} enabled={row.workflowEnabled === true} />
      </Section>
      <Section n={2} title={t("aicc.wf2.test.title")} sub={t("aicc.wf2.test.sub")}>
        <WorkflowTestPanel toolKey={row.key} versions={versions} workspaceId={workspace?.id ?? null} />
      </Section>
    </div>
  );
}

/* ── MODELE, API I KOSZTY ─────────────────────────────────────────────────*/

async function ModelsTab({ supabase, t, row, config, locale, diag }: WithConfig & { locale: string; diag?: string }) {
  const photo = PHOTO_TOOL_KEYS.includes(row.key);
  const thumbTool = row.key === THUMBNAIL_TOOL_KEY;
  const [pickable, path, exec, unit, thumb, thumbDiag] = await Promise.all([
    readPickableModels(supabase), readToolApiPath(supabase, row.key), readExecutionSummary(supabase, row.key),
    photo ? readPhotoToolUnit(supabase, row.key.replace(/^tool_/, "") as PhotoToolSlug) : Promise.resolve(null),
    thumbTool ? readThumbnailAdmin(supabase) : Promise.resolve(null),
    // One run, stage by stage (admin session).
    thumbTool && diag ? readThumbnailDiagnostics(supabase, diag) : Promise.resolve(null),
  ]);
  // The picker is offered only where the runtime READS it. Elsewhere the
  // model comes from another source and is shown as such, read-only.
  const assignable = MODEL_ASSIGNMENT_RUNTIME.has(row.key);

  return (
    <div className="space-y-5">
      {thumb ? (
        // MINIATURKA: its own request (not the shared adapters), its own money.
        <>
          <Card className="p-5">
            <CardHeader title={t("aicc.exec.title")} sub={t("aicc.thumb.pathSub")} />
            <div className="pt-4"><ThumbnailPathCard data={thumb} t={t} /></div>
          </Card>
          <Card className="p-5">
            <CardHeader title={t("aicc.thumb.econTitle")} sub={t("aicc.thumb.econSub")} />
            <div className="pt-4"><ThumbnailEconomics data={thumb} t={t} locale={locale} /></div>
          </Card>
          {thumbDiag && (
            <Card className="p-5" id="diagnostics">
              <CardHeader title={t("aicc.thumb.diag.title")} sub={t("aicc.thumb.diag.sub")} />
              <div className="pt-4">
                {thumbDiag === "unavailable"
                  ? <p className="text-[12.5px] text-danger">{t("aicc.thumb.diag.unavailable")}</p>
                  : <ThumbnailDiagnosticsCard d={thumbDiag} t={t} locale={locale} />}
              </div>
            </Card>
          )}
          <Card className="p-5">
            <CardHeader title={t("aicc.thumb.runsTitle")} sub={t("aicc.thumb.runsSub")} />
            <div className="pt-4"><ThumbnailRuns data={thumb} t={t} locale={locale} /></div>
          </Card>
        </>
      ) : (
      <Card className="p-5">
        <CardHeader title={t("aicc.exec.title")} sub={t("aicc.exec.sub")} />
        <div className="pt-4"><ExecutionPathCard exec={exec} path={path} toolKey={row.key} t={t} /></div>
      </Card>
      )}
      {unit && (
        <Card className="p-5">
          <CardHeader title={t("aicc.photo.title")} sub={t("aicc.photo.sub")} />
          <div className="pt-4"><PhotoToolEconomicsCard unit={unit} t={t} locale={locale} /></div>
        </Card>
      )}
      {assignable && (
        <Card className="p-5">
          <CardHeader title={t("aicc.models.title")} sub={exec.workflowEnabled && exec.workflow ? t("aicc.exec.pickerUnderWorkflow") : t("aicc.models.sub")} />
          <div className="pt-4">
            <ToolModelPicker
              toolKey={row.key}
              models={pickable}
              config={config}
              initial={{
                primaryId: row.models.find((m) => m.role === "primary")?.id ?? null,
                fallbackId: row.models.find((m) => m.role === "fallback")?.id ?? null,
                allowedIds: row.models.filter((m) => m.role === "allowed").map((m) => m.id),
              }}
            />
          </div>
        </Card>
      )}
      {row.serviceSlug && <EconomicsTab supabase={supabase} t={t} row={row} locale={locale} />}
      <p className="text-xs text-faint">
        {t("aicc.exec.pricesNote")}{" "}
        <Link href="/admin/ai/modele" className="font-semibold text-accent hover:underline">{t("aicc.exec.pricesLink")}</Link>
      </p>
      <HistoryTab supabase={supabase} t={t} row={row} locale={locale} />
    </div>
  );
}

/* ── WIEDZA ───────────────────────────────────────────────────────────────*/

async function KnowledgeTab({ supabase, t, row, locale }: Ctx & { locale: string }) {
  const [{ data: sets }, { data: assigned }] = await Promise.all([
    supabase.from("knowledge_sets")
      .select("id, name, status, file_count, updated_at")
      .order("updated_at", { ascending: false }).limit(100),
    supabase.from("ai_tool_knowledge").select("set_id").eq("tool_key", row.key),
  ]);
  const setIds = (sets ?? []).map((s) => s.id);
  const { data: examples } = setIds.length
    ? await supabase.from("knowledge_examples").select("set_id, review_status").in("set_id", setIds).limit(20000)
    : { data: [] as { set_id: string; review_status: string }[] };
  const exampleCount = new Map<string, number>();
  const pendingCount = new Map<string, number>();
  for (const e of examples ?? []) {
    if (e.review_status === "pending") pendingCount.set(e.set_id, (pendingCount.get(e.set_id) ?? 0) + 1);
    else if (e.review_status === "approved") exampleCount.set(e.set_id, (exampleCount.get(e.set_id) ?? 0) + 1);
  }
  const assignedIds = new Set((assigned ?? []).map((a) => a.set_id));
  const setName = new Map((sets ?? []).map((s) => [s.id, s.name]));

  // The review queue: candidates from the sets THIS tool uses.
  const assignedList = [...assignedIds];
  const { data: pendingRows } = assignedList.length
    ? await supabase.from("knowledge_examples")
        .select("id, set_id, reference_path, generated_path, prompt_used, scene, product_category, tags, confidence, source_ref")
        .in("set_id", assignedList).eq("review_status", "pending")
        .order("created_at", { ascending: true }).limit(20)
    : { data: [] as never[] };
  const paths = (pendingRows ?? []).flatMap((r) => [r.reference_path, r.generated_path]).filter(Boolean) as string[];
  const { data: signed } = paths.length
    ? await supabase.storage.from("knowledge").createSignedUrls(paths, 900)
    : { data: [] as { path: string | null; signedUrl: string }[] };
  const urlOf = new Map((signed ?? []).map((u) => [u.path, u.signedUrl]));
  const review: ReviewItem[] = (pendingRows ?? []).map((r) => ({
    id: r.id, setName: setName.get(r.set_id) ?? "—",
    beforeUrl: r.reference_path ? urlOf.get(r.reference_path) ?? null : null,
    afterUrl: r.generated_path ? urlOf.get(r.generated_path) ?? null : null,
    prompt: r.prompt_used, scene: r.scene, category: r.product_category, tags: r.tags ?? [],
    confidence: r.confidence === null ? null : Number(r.confidence), sourceRef: r.source_ref,
  }));

  const stats = await readEngineAnalytics(supabase, row.key, assignedList);
  const votes = stats.likes + stats.dislikes;
  const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : "—");

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <CardHeader title={t("aicc.knowledge.title")} sub={t("aicc.knowledge.sub")} />
      </Card>

      <Section n={1} title={t("aicc.knowledge.setsTitle")} sub={t("aicc.knowledge.setsSub")}>
        <div className="space-y-4">
          <KnowledgeImport toolKey={row.key} />
          <ToolKnowledge toolKey={row.key} locale={locale}
            sets={(sets ?? []).map((s) => ({
              id: s.id, name: s.name, status: s.status,
              examples: exampleCount.get(s.id) ?? 0,
              pending: pendingCount.get(s.id) ?? 0,
              files: s.file_count ?? 0,
              updatedAt: s.updated_at,
              assigned: assignedIds.has(s.id),
            }))} />
        </div>
      </Section>

      <Section n={2} title={t("aicc.knowledge.reviewTitle")} sub={t("aicc.knowledge.reviewSub")}>
        <KnowledgeReview toolKey={row.key} items={review} />
      </Section>

      <Section n={3} title={t("aicc.knowledge.topTitle")} sub={t("aicc.knowledge.topSub", { n: MIN_SAMPLE })}>
        {stats.topExamples.length === 0 ? (
          <p className="text-sm text-muted">{t("aicc.knowledge.topEmpty")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl bg-raised" data-top-examples>
            {stats.topExamples.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-[13px]">
                <span className="min-w-0 flex-1 truncate">{e.scene || e.category || setName.get(e.setId) || e.id.slice(0, 8)}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted">
                  {t("aicc.knowledge.exampleStats", { usage: e.usage, likes: e.likes, dislikes: e.dislikes })}
                </span>
                <Badge tone={e.sampleOk ? "success" : "neutral"}>
                  {e.sampleOk ? t("aicc.knowledge.score", { n: Math.round(e.score * 100) }) : t("aicc.knowledge.fewVotes")}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section n={4} title={t("aicc.analytics.title")} sub={t("aicc.analytics.sub")}>
        <dl className="grid grid-cols-2 gap-3 text-[13px] sm:grid-cols-3 lg:grid-cols-4" data-analytics>
          <Stat label={t("aicc.analytics.runs")} value={String(stats.runs)} />
          <Stat label={t("aicc.analytics.okRate")} value={pct(stats.ok, stats.runs)} />
          <Stat label={t("aicc.analytics.likeRate")} value={votes ? `👍 ${pct(stats.likes, votes)} · 👎 ${pct(stats.dislikes, votes)}` : "—"} />
          <Stat label={t("aicc.analytics.votes")} value={String(votes)} />
          <Stat label={t("aicc.analytics.workflowOk")} value={stats.workflowRuns ? pct(stats.workflowOk, stats.workflowRuns) : "—"} />
          <Stat label={t("aicc.analytics.blocked")} value={String(stats.blocked)} />
          <Stat label={t("aicc.analytics.avgCredits")} value={stats.avgCredits === null ? "—" : stats.avgCredits.toFixed(1)} />
          <Stat label={t("aicc.analytics.avgDuration")} value={stats.avgDurationMs === null ? "—" : `${(stats.avgDurationMs / 1000).toFixed(1)} s`} />
        </dl>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <SceneList title={t("aicc.analytics.bestScenes")} rows={stats.bestScenes} empty={t("aicc.analytics.noScenes", { n: MIN_SAMPLE })} />
          <SceneList title={t("aicc.analytics.worstScenes")} rows={stats.worstScenes} empty={t("aicc.analytics.noScenes", { n: MIN_SAMPLE })} />
        </div>
        {Object.keys(stats.reasons).length > 0 && (
          <p className="mt-4 flex flex-wrap gap-1.5">
            {Object.entries(stats.reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
              <Badge key={k} tone="neutral">{t(`aicc.reason.${k}`)} · {n}</Badge>
            ))}
          </p>
        )}
        <p className="mt-4 text-xs text-faint">{t("aicc.analytics.feedbackNote")}</p>
      </Section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-raised px-3.5 py-3">
      <dt className="truncate text-xs text-muted">{label}</dt>
      <dd className="mt-1 truncate font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function SceneList({ title, rows, empty }: { title: string; rows: { scene: string; likes: number; dislikes: number }[]; empty: string }) {
  return (
    <div className="min-w-0">
      <p className="mb-2 text-xs font-semibold text-muted">{title}</p>
      {rows.length === 0 ? <p className="text-xs text-faint">{empty}</p> : (
        <ul className="space-y-1.5">
          {rows.map((r) => (
            <li key={r.scene} className="flex items-center gap-2 text-[13px]">
              <span className="min-w-0 flex-1 truncate">{r.scene}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted">👍 {r.likes} · 👎 {r.dislikes}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ── EKONOMIA ─────────────────────────────────────────────────────────────*/

async function EconomicsTab({ supabase, t, row, locale }: Ctx & { locale: string }) {
  // Attributed by TOOL, not by service slug: every engine image tool is
  // booked as image_generation, so a service filter showed Retusz/Moda as
  // empty and folded them into the generator.
  const econ = await readOneToolEconomics(supabase, row.key);
  return (
    <div className="space-y-4">
      <ToolEconomicsPanel today={econ.today} days30={econ.days30} usdToPln={econ.usdToPln} locale={locale} t={t} />
      <p className="text-xs text-faint">{t("aicc.econ.note", { fx: econ.usdToPln.toFixed(2) })}</p>
      {econ.truncated && <p className="text-xs text-warning">{t("aicc.econ.truncated")}</p>}
    </div>
  );
}

/* ── HISTORIA ─────────────────────────────────────────────────────────────*/

async function HistoryTab({ supabase, t, row, locale }: Ctx & { locale: string }) {
  const [history, runs] = await Promise.all([
    readUsageHistory(supabase, { toolKey: row.key, days: 30, limit: 50 }),
    toolHasPromptEngine(row.key) ? readEngineRuns(supabase, row.key, 30) : Promise.resolve([]),
  ]);
  const toolLabel = (k: string) => {
    const label = t(`aicc.toolName.${k}`);
    return label === `aicc.toolName.${k}` ? k : label;
  };

  return (
    <div className="space-y-5">
    {toolHasPromptEngine(row.key) && <EngineRuns t={t} runs={runs} locale={locale} />}
    {row.key === "prompts" && <ShotSessions supabase={supabase} t={t} locale={locale} />}
    <Card>
      <CardHeader title={t("aicc.history.title")} sub={t("aicc.history.sub")} />
      <UsageHistoryList rows={history.rows} usdToPln={history.usdToPln} locale={locale} t={t} toolLabel={toolLabel} />
    </Card>
    </div>
  );
}

/**
 * PRZEBIEGI SILNIKA — admin-only trace: engine / prompt / workflow version,
 * model, knowledge examples, scene, cost, duration, step outcomes, feedback.
 * Names, codes and timings only: no prompt text is stored in a run.
 */
function EngineRuns({ t, runs, locale }: Pick<Ctx, "t"> & { runs: Awaited<ReturnType<typeof readEngineRuns>>; locale: string }) {
  return (
    <Card>
      <CardHeader title={t("aicc.runs.title")} sub={t("aicc.runs.sub")} />
      {runs.length === 0 ? (
        <p className="px-5 py-10 text-center text-sm text-muted">{t("aicc.runs.empty")}</p>
      ) : (
        <ul className="divide-y divide-line" data-engine-runs>
          {runs.map((r) => (
            <li key={r.id} className="space-y-1.5 px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={r.status === "ok" ? "success" : r.status === "blocked" || r.status === "partial" ? "warning"
                  : r.status === "queued" || r.status === "running" ? "accent" : "danger"}>
                  {t(`aicc.runs.status.${r.status}`)}
                </Badge>
                <Badge tone="neutral">{t(`aicc.engine.${r.mode}`)}</Badge>
                {r.runKind === "workflow_test" && <Badge tone="info">{t("aicc.runs.test")}</Badge>}
                {r.expected !== null && r.delivered !== null && r.runKind !== "trace" && (
                  <Badge tone="neutral">{t("aicc.runs.delivered", { n: r.delivered, of: r.expected })}</Badge>
                )}
                {r.promptVersion !== null && <Badge tone="neutral">{t("aicc.runs.promptV", { n: r.promptVersion })}</Badge>}
                {r.workflowVersion !== null && <Badge tone="neutral">{t("aicc.runs.workflowV", { n: r.workflowVersion })}</Badge>}
                {r.feedback && <Badge tone={r.feedback === "like" ? "success" : "danger"}>{r.feedback === "like" ? "👍" : "👎"}</Badge>}
                <span className="ml-auto shrink-0 text-xs text-faint" title={formatDate(r.createdAt, locale)}>
                  <RelativeTime at={r.createdAt} locale={locale} t={t} />
                </span>
              </div>
              <p className="break-words text-xs text-muted">
                {[
                  r.engineVersion ? `${t("aicc.runs.engine")} ${r.engineVersion}` : null,
                  r.modelLabel ?? (r.modelId ? `${t("aicc.runs.model")} ${r.modelId.slice(0, 8)}` : null),
                  r.knowledgeIds.length ? t("aicc.runs.knowledge", { n: r.knowledgeIds.length, ids: r.knowledgeIds.map((k) => k.slice(0, 8)).join(", ") }) : null,
                  r.sceneExampleId ? t("aicc.runs.scene", { id: r.sceneExampleId.slice(0, 8) }) : null,
                  r.credits !== null ? `${r.credits} kr.` : null,
                  r.costUsdMicros !== null
                    ? `${t("aicc.runs.cost")} $${(r.costUsdMicros / 1_000_000).toFixed(4)}${r.costUnknown ? ` + ${t("aicc.exec.costUnknown")} ×${r.costUnknown}` : ""}`
                    : r.costUnknown ? `${t("aicc.runs.cost")} ${t("aicc.exec.costUnknown")}` : null,
                  r.durationMs !== null ? `${(r.durationMs / 1000).toFixed(1)} s` : null,
                  r.error ? `${t("aicc.runs.error")} ${r.error}` : null,
                ].filter(Boolean).join(" · ") || "—"}
              </p>
              {r.steps.length > 0 && (
                <p className="flex flex-wrap gap-1">
                  {r.steps.map((st, i) => (
                    <Badge key={`${st.n}-${i}`} tone={st.status === "ok" ? "success" : st.status === "skipped" ? "neutral" : st.status === "partial" ? "warning" : "danger"}>
                      {st.n}. {st.name} · {t(`aicc.runs.step.${st.status}`)}{st.items ? ` · ${st.items}` : ""}{st.ms ? ` · ${(st.ms / 1000).toFixed(1)} s` : ""}{st.attempts > 1 ? ` · ×${st.attempts}` : ""}{st.executors?.length ? ` · ${st.executors.join(", ")}` : ""}
                    </Badge>
                  ))}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/**
 * SESJE UJĘĆ — what "Silnik ujęć" used to be a menu entry for.
 *
 * A usage event says a call was billed; a session says what the customer was
 * actually trying to photograph and how many of its concepts were generated.
 * Only GrovShot plans concepts, so only GrovShot shows this.
 */
async function ShotSessions({ supabase, t, locale }: Omit<Ctx, "row"> & { locale: string }) {
  const { data: sessions } = await supabase
    .from("prompt_sessions")
    .select("id, product_name, status, aspect_ratio, created_at, workspaces(name)")
    .order("created_at", { ascending: false })
    .limit(20);

  const ids = (sessions ?? []).map((s) => s.id);
  const counts = new Map<string, { total: number; generated: number }>();
  if (ids.length > 0) {
    const { data: prompts } = await supabase
      .from("generated_prompts").select("session_id, generation_count").in("session_id", ids);
    for (const p of prompts ?? []) {
      if (!p.session_id) continue;
      const c = counts.get(p.session_id) ?? { total: 0, generated: 0 };
      c.total += 1;
      if ((p.generation_count ?? 0) > 0) c.generated += 1;
      counts.set(p.session_id, c);
    }
  }

  return (
    <Card>
      <CardHeader title={t("admin.concepts.title")} sub={t("admin.concepts.sub")} />
      {(sessions ?? []).length === 0 ? (
        <p className="px-5 py-10 text-center text-sm text-muted">{t("admin.concepts.empty")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {(sessions ?? []).map((s) => {
            const c = counts.get(s.id);
            return (
              <li key={s.id}>
                <Link href={`/admin/ai/sesje/${s.id}`}
                  className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-raised/50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold">{s.product_name}</span>
                    <span className="block truncate text-xs text-faint">
                      {(s.workspaces as { name?: string } | null)?.name ?? "—"} ·{" "}
                      {formatDate(s.created_at, locale)} · {s.aspect_ratio}
                    </span>
                  </span>
                  {c && (
                    <span className="shrink-0 text-xs tabular-nums text-muted">
                      {t("admin.concepts.generated")}: {c.generated}/{c.total}
                    </span>
                  )}
                  <Badge tone={s.status === "ready" ? "success"
                    : s.status === "failed" ? "danger" : "accent"}>{s.status}</Badge>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
