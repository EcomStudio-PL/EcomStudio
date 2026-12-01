import "server-only";
import { credits2, grovshotImagePrice, grovshotPrices, grovshotRegenPrice } from "@/lib/server/tool-prices";
import type { Json } from "@/lib/database.types";
import type { Client } from "@/lib/services/workspace";
import { dispatchToken } from "@/lib/server/server-token";
import { slotRefusal } from "@/lib/server/slot-refusal";
import { validPhotoPath } from "@/lib/server/thumbnail/run";
import { resolveShotBriefs } from "@/lib/server/shot-plan";
import { grovshotV2Enabled, isAdminUserId } from "@/lib/server/grovshot-v2/flag";
import { readOrderPhotos, sha256 } from "@/lib/server/grovshot-v2/media";
import { roleBackends } from "@/lib/server/grovshot-v2/backends";
import { imageUnitPrice, readEngineState } from "@/lib/server/grovshot-v2/settings";
import { parseDimensions, DESCRIPTION_MAX, type StartBody, type StartResult } from "@/lib/server/grovshot-v2/start";
import type { ShotInput } from "@/lib/server/grovshot-v2/lifestyle";
import { readKb } from "@/lib/grovshot-shot/kb";
import { implementationFor, parseRelease, releasePin, releaseRunnable, type EngineRelease, type ReleasePin } from "@/lib/grovshot-shot/engine-versions";
import { parseUserPlan } from "@/lib/grovshot-shot/plan";
import { IMAGE_MAX_CALLS, orderPromptVariant, orderReferenceMode, parseShotSettings } from "@/lib/grovshot-shot/settings";

/**
 * GROVBASE SHOT — STARTING AN ORDER ON THE LIFESTYLE ENGINE. Nothing is
 * charged here: a shot is charged when its image is delivered (V2's ledger
 * path, unchanged); the balance and the order caps are checked in SQL
 * (grovshot_run_create) against what the member's open orders may still
 * charge. Refused before anything is paid when the engine is not this
 * customer's (flag, the margin gate) → `engine_v1`; no ACTIVE knowledge
 * version → `knowledge_unpublished`; a step's Claude model or Nano Banana Pro
 * cannot be asked → named; the price shown is not the live one →
 * `price_changed`. The order pins the knowledge version (id + hash), the
 * engine settings and the engine version: it ends on them, whatever is
 * activated later.
 *
 * VERSION CONTROL (28.11.2026): the settings, the knowledge version and the
 * implementation come from the ENGINE RELEASE (grovshot_engine_versions) the
 * database hands this caller — the Produkcyjna one, or the Testowa one for an
 * admin (decided in SQL from the caller's role). Never from the live admin
 * settings: an admin's edit reaches customers only by publishing a release.
 * No release, or one this deployment cannot run → refused before anything is
 * paid (`engine_unconfigured` / `engine_unavailable`).
 */

/** The release a NEW order of this caller runs on, checked against this deployment. */
export async function pickRelease(supabase: Client): Promise<{ ok: true; release: EngineRelease } | { ok: false; error: string; blockers?: string[] }> {
  const { data, error } = await supabase.rpc("grovshot_engine_version_pick", { p_token: dispatchToken() ?? "" });
  if (error) return { ok: false, error: "engine_unavailable", blockers: ["release:unreadable"] };
  const release = parseRelease(data);
  if (!release) return { ok: false, error: "engine_unconfigured", blockers: ["release:none"] };
  const runnable = releaseRunnable(release);
  if (!runnable.ok) return { ok: false, error: "engine_unavailable", blockers: [`release:${runnable.reason}`] };
  return { ok: true, release };
}

export const NOTES_MAX = 1_000;
/** The manual shot plan is an admin's tool; a customer's request carrying one is refused. */
const RUNS_PER_HOUR = 20;
const UNCHARGED_PER_DAY = 30;

export async function startShotOrder(supabase: Client, userId: string, workspaceId: string, body: StartBody & { notes?: unknown; userPlan?: unknown }): Promise<StartResult> {
  const photos = Array.isArray(body.photos) ? body.photos : [];
  if (photos.length === 0 || photos.length > 10 || !photos.every((p) => validPhotoPath(p, workspaceId)) || new Set(photos).size !== photos.length) {
    return { ok: false, error: "invalid_input" };
  }
  const shots = typeof body.shots === "number" && Number.isInteger(body.shots) ? body.shots : 0;
  if (shots < 1 || shots > 10) return { ok: false, error: "invalid_input" };
  if (body.sessionType !== undefined && body.sessionType !== "lifestyle") return { ok: false, error: "engine_v1" };
  const description = typeof body.description === "string" ? body.description.replace(/\r\n/g, "\n").trim() : "";
  if (Array.from(description).length > DESCRIPTION_MAX) return { ok: false, error: "description_too_long" };
  // Hundredths of a credit (Cennik V2: 2 + 1.25 × N).
  const quotedTotal = typeof body.quotedTotal === "number" && Number.isFinite(body.quotedTotal)
    && Math.round(body.quotedTotal * 100) === body.quotedTotal * 100 ? body.quotedTotal : null;
  if (quotedTotal === null) return { ok: false, error: "invalid_input" };
  // The old form's dimensions travel as part of the notes (the description is the source of dimensions).
  const dims = parseDimensions(body.dimensions);
  if (!dims.ok) return { ok: false, error: "invalid_dimensions" };
  const rawNotes = typeof body.notes === "string" ? body.notes.trim() : "";
  if (Array.from(rawNotes).length > NOTES_MAX) return { ok: false, error: "notes_too_long" };
  const notes = [rawNotes, dims.text ? `Wymiary podane przez klienta: ${dims.text}` : ""].filter(Boolean).join("\n");

  if (!(await grovshotV2Enabled(supabase, userId, workspaceId, { sessionType: "lifestyle" }))) return { ok: false, error: "engine_v1" };
  const admin = await isAdminUserId(supabase, userId);
  // Admin-only parameters are refused from anyone else — never just hidden.
  if (!admin && (body.userPlan !== undefined || (Array.isArray(body.shotBriefs) && body.shotBriefs.length > 0))) return { ok: false, error: "invalid_input" };
  // An admin's plan: the new rows, or the current form's shot briefs (text + one reference photo per row).
  const briefs = admin && body.userPlan === undefined ? resolveShotBriefs(body.shotBriefs, photos as string[]) : null;
  if (briefs && !briefs.ok) return { ok: false, error: "invalid_shot_plan" };
  const planRaw = body.userPlan !== undefined ? body.userPlan
    : briefs?.ok && briefs.briefs?.length ? briefs.briefs.slice(0, shots).map((x, i) => ({ numer: i + 1, opis: x.text, ...(x.refIndex ? { referencje: [x.refIndex] } : {}) }))
      : undefined;
  const userPlan = admin && planRaw !== undefined ? parseUserPlan(planRaw, { shots, photoCount: photos.length }) : null;
  if (userPlan === "invalid") return { ok: false, error: "invalid_shot_plan" };

  const picked = await pickRelease(supabase);
  if (!picked.ok) return picked;
  const release = picked.release;
  const settings = parseShotSettings(release.settings ?? null);
  if (!settings.ok) return { ok: false, error: "config_invalid", blockers: settings.errors };
  if (!settings.settings.scenarios.lifestyle) return { ok: false, error: "engine_v1" };
  if (Array.from(description).length < settings.settings.description_min_chars) return { ok: false, error: "description_too_short" };

  // The release's OWN knowledge version (by id, hash-checked) — not whichever is active now.
  const { data: kbRow, error: kbError } = await supabase.rpc("grovshot_shot_kb", { p_token: dispatchToken() ?? "", p_version_id: release.kb_version_id });
  if (kbError) return { ok: false, error: "knowledge_unreadable" };
  const kbPin = kbRow as { id?: string; version?: number; sha256?: string; parsed?: unknown } | null;
  if (!kbPin?.id || !kbPin.sha256 || !readKb(kbPin.parsed)) return { ok: false, error: "knowledge_unpublished", blockers: ["knowledge_unpublished"] };
  if (kbPin.id !== release.kb_version_id || kbPin.sha256 !== release.kb_sha256) return { ok: false, error: "engine_unavailable", blockers: ["release:knowledge_mismatch"] };

  const state = await readEngineState(supabase);
  if (!state.model) return { ok: false, error: "model_unavailable", blockers: state.blockers };
  if (state.model.identifier !== release.models.image?.identifier) return { ok: false, error: "engine_unavailable", blockers: ["release:image_model_mismatch"] };
  const roles = (await roleBackends(supabase, settings.settings.models as never).catch(() => null))?.status ?? [];
  const unusable = roles.filter((r) => !r.usable).map((r) => `models.${r.role}:${r.primary.state}`);
  if (roles.length === 0 || unusable.length > 0) return { ok: false, error: "analysis_unavailable", blockers: unusable.length ? unusable : ["models:unreadable"] };
  const ratio = typeof body.aspectRatio === "string" ? body.aspectRatio : "";
  const resolution = typeof body.resolution === "string" ? body.resolution : "";
  if (!state.model.ratios.includes(ratio) || !state.model.resolutions.includes(resolution)) return { ok: false, error: "invalid_input" };
  // CENNIK V2: GrovShot's own prices — the image at this size (whatever the
  // model) and the order's analysis once. Before the rows exist: the model's
  // price and no analysis, exactly as before.
  const prices = await grovshotPrices(supabase);
  const unit = grovshotImagePrice(prices, resolution) ?? state.model.pricing[resolution];
  if (typeof unit !== "number" || unit <= 0) return { ok: false, error: "model_unavailable" };
  const analysis = grovshotImagePrice(prices, resolution) !== null ? prices.analysis ?? 0 : 0;
  const quote = { unit, analysis, total: credits2(analysis + unit * shots) };
  if (quote.total !== quotedTotal) return { ok: false, error: "price_changed", quote };
  const unitPrice = imageUnitPrice(state, resolution);
  if (unitPrice === null) return { ok: false, error: "model_unavailable", blockers: ["price_unknown"] };

  const read = await readOrderPhotos(supabase, photos as string[]);
  if (!read.ok) return { ok: false, error: read.error };
  const shas = read.photos.map((p) => p.sha256);
  const input: ShotInput & { release: ReleasePin } = {
    v: 2, engine: "grovshot_v2", pipeline: "lifestyle", engine_version: release.engine_impl, test: false,
    photos: photos as string[], photo_shas: shas, shots, aspect_ratio: ratio, resolution, session_type: "lifestyle",
    description, notes, user_plan: userPlan ?? null,
    quote, model: { id: state.model.id, identifier: state.model.identifier, provider: state.model.providerSlug },
    unit_price_usd_micros: unitPrice,
    budget_cap_usd_micros: Math.round(settings.settings.text_budget_usd * 1_000_000 + shots * IMAGE_MAX_CALLS * (unitPrice + 10_000)),
    settings: settings.settings,
    // Prompt B + references V2 (13.11.2026) only where the setting allows it —
    // "b_admin": admins' orders; the order keeps its variant to the end.
    prompt_variant: orderPromptVariant(settings.settings.prompt.variant, admin),
    // Exact references (26.11.2026): the plan's photos unchanged — pinned per order.
    reference_mode: orderReferenceMode(settings.settings.prompt.references, admin),
    kb: { version_id: kbPin.id, version: Number(kbPin.version) || 0, sha256: kbPin.sha256 },
    // The release the order is bound to (Admin → Wersje silnika); it ends on it.
    release: releasePin(release),
  };
  const bucket = Math.floor(Date.now() / 300_000);
  const key = `gsls:${workspaceId}:${bucket}:${sha256(JSON.stringify({ shas, d: sha256(description), notes, shots, ratio, resolution, userPlan, kb: kbPin.sha256, release: release.id })).slice(0, 40)}`;
  const { data, error } = await supabase.rpc("grovshot_run_create", {
    p_token: dispatchToken() ?? "",
    p_run: {
      workspace_id: workspaceId, idempotency_key: key, run_kind: "grovshot", shots, engine_version: release.engine_impl,
      prompt_version: input.kb.version, runs_per_hour: RUNS_PER_HOUR, uncharged_per_day: UNCHARGED_PER_DAY, input,
    } as unknown as Json,
  });
  const out = (error ? null : data) as { id?: string; created?: boolean; error?: string; missing?: number } | null;
  if (!out) return { ...(slotRefusal(error?.message) ?? { ok: false, error: "run_create_failed" }), quote };
  if (out.error === "insufficient_credits") return { ok: false, error: "insufficient_credits", quote, missingCredits: out.missing ?? undefined };
  if (out.error) return { ok: false, error: out.error, quote };
  if (!out.id) return { ok: false, error: "run_create_failed", quote };
  return { ok: true, runId: out.id, created: Boolean(out.created), quote };
}

/**
 * A PAID REGENERATION of one shot of the member's own lifestyle order: the
 * same final prompt and references (the order's pinned knowledge, settings
 * and model), one new generation, charged only when its image is delivered —
 * a new order of one shot on the same ledger path. The earlier image stays;
 * the customer picks the version the set uses.
 */
type SrcRun = { user_id?: string; workspace_id?: string; run_kind?: string; status?: string; input?: Record<string, unknown> };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readSrc(supabase: Client, runId: string): Promise<SrcRun | null> {
  const { data: rows } = await supabase.rpc("ai_engine_run_read", { p_token: dispatchToken() ?? "", p_run_id: runId });
  return Array.isArray(rows) ? (rows[0] as SrcRun | undefined) ?? null : null;
}

/** The server's retry decision for one shot of a source order (0187 grovshot_shot_retry_state). */
type RetryState =
  | { state: "not_found" | "order_in_progress" | "delivered" }
  | { state: "in_progress"; run_id: string }
  | { state: "missing"; retryable: boolean; reason: string; latest_run_id: string; attempts?: number };

async function retryState(supabase: Client, sourceRunId: string, shot: number): Promise<RetryState | null> {
  const { data, error } = await supabase.rpc("grovshot_shot_retry_state", { p_token: dispatchToken() ?? "", p_run_id: sourceRunId, p_shot: shot });
  if (error || !data || typeof data !== "object") return null;
  return data as RetryState;
}

/**
 * `retry` = "Spróbuj ponownie" on the gallery's failed-shot tile: ONE missing
 * shot again, on its stored prompt. Idempotent across clicks AND devices — the
 * key is derived from the attempt that failed (every device sees the same
 * one); while a retry runs, every click lands on THAT run; a delivered shot is
 * never generated again this way. Without `retry` (a delivered tile's "new
 * version"): one click = one generation, as before.
 *
 * Either way the new order keeps the SOURCE order's engine version, release,
 * knowledge, settings, model, prompt variant and reference mode — and is
 * refused (nothing created, nothing charged) when this deployment has no
 * implementation mapped to that engine version, or the shot has no stored
 * prompt (blocked before generation) / was refused for safety.
 */
export async function startShotRegen(
  supabase: Client, userId: string, workspaceId: string, clickedRunId: string, clickedShot: number, quotedTotal: unknown,
  requestId?: string | null, opts: { retry?: boolean } = {},
): Promise<StartResult> {
  if (!Number.isInteger(clickedShot) || clickedShot < 1 || clickedShot > 10) return { ok: false, error: "invalid_input" };
  const own = (r: SrcRun | null): r is SrcRun & { input: Record<string, unknown> } =>
    Boolean(r && r.input && r.user_id === userId && r.workspace_id === workspaceId && r.run_kind === "grovshot" && r.input.pipeline === "lifestyle");
  // A tile that is itself a regeneration regenerates the ORIGINAL order's shot
  // (one level: a regeneration always points at its order, never at another
  // regeneration) — same prompt, same references, a new separate image.
  let sourceRunId = clickedRunId;
  let shot = clickedShot;
  let src = await readSrc(supabase, sourceRunId);
  if (!own(src)) return { ok: false, error: "not_found" };
  const link = src.input.regen as { source_run_id?: unknown; shot?: unknown } | null | undefined;
  if (link) {
    if (typeof link.source_run_id !== "string" || !UUID_RE.test(link.source_run_id) || !Number.isInteger(link.shot)) return { ok: false, error: "not_found" };
    sourceRunId = link.source_run_id;
    shot = Number(link.shot);
    src = await readSrc(supabase, sourceRunId);
    if (!own(src) || src.input.regen) return { ok: false, error: "not_found" };
  }
  const input = src.input;
  if (src.status === "queued" || src.status === "running") return { ok: false, error: "order_in_progress" };
  if (shot > Number(input.shots)) return { ok: false, error: "invalid_input" };
  if (!(await grovshotV2Enabled(supabase, userId, workspaceId, { sessionType: "lifestyle" }))) return { ok: false, error: "engine_v1" };
  // The SOURCE order's engine — run by the implementation mapped to it, or refused.
  const srcEngine = typeof input.engine_version === "string" ? input.engine_version : "";
  if (!implementationFor(srcEngine)) return { ok: false, error: "engine_unavailable" };
  const rs = await retryState(supabase, sourceRunId, shot);
  if (!rs) return { ok: false, error: "run_create_failed" };
  if (rs.state === "not_found") return { ok: false, error: "not_found" };
  if (rs.state === "order_in_progress") return { ok: false, error: "order_in_progress" };
  if (rs.state === "missing" && !rs.retryable) return { ok: false, error: "shot_not_retryable", blockers: [rs.reason] };
  if (opts.retry && rs.state === "delivered") return { ok: false, error: "already_delivered" };
  const state = await readEngineState(supabase);
  const resolution = String(input.resolution ?? "");
  // A regenerated shot reuses the order's analysis: the image price only.
  // Pricing V3: the single-shot regeneration price (no analysis).
  const unit = grovshotRegenPrice(await grovshotPrices(supabase), resolution) ?? state.model?.pricing[resolution];
  if (!state.model || typeof unit !== "number" || unit <= 0) return { ok: false, error: "model_unavailable" };
  const quote = { unit, analysis: 0, total: unit };
  if (quotedTotal !== quote.total) return { ok: false, error: "price_changed", quote };
  // A retry already running (this device or another): that run, no second one.
  if (opts.retry && rs.state === "in_progress") return { ok: true, runId: rs.run_id, created: false, quote };
  const unitPrice = imageUnitPrice(state, resolution);
  if (unitPrice === null) return { ok: false, error: "model_unavailable" };
  const regenInput: ShotInput & { release?: unknown } = {
    v: 2, engine: "grovshot_v2", pipeline: "lifestyle", engine_version: srcEngine, test: false,
    photos: input.photos as string[], photo_shas: input.photo_shas as string[], shots: 1,
    aspect_ratio: String(input.aspect_ratio), resolution, session_type: "lifestyle", description: "", notes: "", user_plan: null,
    quote, model: input.model as ShotInput["model"], unit_price_usd_micros: unitPrice,
    budget_cap_usd_micros: IMAGE_MAX_CALLS * (unitPrice + 10_000),
    settings: input.settings, kb: input.kb as ShotInput["kb"], regen: { source_run_id: sourceRunId, shot },
    // The source order's own variant, reference mode and release (records; the
    // prompt text and references are copied from its stored steps).
    ...(input.prompt_variant === "a" || input.prompt_variant === "b" ? { prompt_variant: input.prompt_variant } : {}),
    ...(input.reference_mode === "auto" || input.reference_mode === "exact" ? { reference_mode: input.reference_mode } : {}),
    ...(input.release && typeof input.release === "object" ? { release: input.release } : {}),
  };
  // One confirmed click = one generation: the client's request id makes a
  // double submit of the SAME click land on the same run; a new click is a new
  // image. Without an id (older clients): one per shot per 5 minutes.
  const key = opts.retry && rs.state === "missing"
    ? `gslsf:${workspaceId}:${sha256(`${sourceRunId}:${shot}:${rs.latest_run_id}`).slice(0, 40)}`
    : requestId && UUID_RE.test(requestId)
    ? `gslsr:${workspaceId}:${sha256(`${sourceRunId}:${shot}:${requestId}`).slice(0, 40)}`
    : `gslsr:${workspaceId}:${Math.floor(Date.now() / 300_000)}:${sha256(`${sourceRunId}:${shot}`).slice(0, 32)}`;
  const { data, error } = await supabase.rpc("grovshot_run_create", {
    p_token: dispatchToken() ?? "",
    p_run: {
      workspace_id: workspaceId, idempotency_key: key, run_kind: "grovshot", shots: 1, engine_version: srcEngine,
      prompt_version: Number((input.kb as { version?: number } | undefined)?.version) || null,
      runs_per_hour: RUNS_PER_HOUR, uncharged_per_day: UNCHARGED_PER_DAY, input: regenInput,
    } as unknown as Json,
  });
  const out = (error ? null : data) as { id?: string; created?: boolean; error?: string; missing?: number } | null;
  if (!out) return { ...(slotRefusal(error?.message) ?? { ok: false, error: "run_create_failed" }), quote };
  if (out.error === "insufficient_credits") return { ok: false, error: "insufficient_credits", quote, missingCredits: out.missing ?? undefined };
  if (out.error) return { ok: false, error: out.error, quote };
  if (!out.id) return { ok: false, error: "run_create_failed", quote };
  return { ok: true, runId: out.id, created: Boolean(out.created), quote };
}
