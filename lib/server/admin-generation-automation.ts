import "server-only";
import type { Client } from "@/lib/services/workspace";
import {
  ADMIN_GEN_UUID, FILE_TOKEN_TTL_S, safeWorkspacePath, sealFileClaim, toolOf,
} from "@/lib/server/admin-generation";
import { readShotRuns, type ShotRunView } from "@/lib/server/grovshot-shot/admin";
import { readRecentRuns, type V2RunView } from "@/lib/server/grovshot-v2/admin";
import type { AdminGenAutomation } from "@/lib/admin-generation-types";

/**
 * ADMIN GENERATION INSPECTOR → „Przebieg automatyzacji” (V4.06).
 *
 * The RECORDED run of the GrovShot order a job belongs to, in the very format
 * the existing admin previews read (GrovBase Shot → Testy / Jakość for the
 * lifestyle engine: `readShotRuns` + `RunView`; the early V2 template pipeline:
 * `readRecentRuns` + `GsV2RunCard`). Nothing is reconstructed: the run is the
 * one the job's own row names (`settings.run_id`, written by the server at
 * delivery), in the SAME workspace as the job; anything else is "no recorded
 * run".
 *
 * READ-ONLY. No write, no AI call, no credit, no driving of a queued order
 * (the Testy route's GET drives an admin's own idle test — this never does).
 * The admin's own session reads, so RLS (`is_admin()`) and the storage
 * policies decide too; the route re-checks the role on every request.
 *
 * WHAT NEVER LEAVES. The V4.05 rule for files: the browser never holds a
 * storage path or a signed storage URL — every picture is a sealed 15-minute
 * token for THIS admin and THIS job (served by /api/admin/generations/file,
 * `thumb` variant, which is not an audited "view"). The network-boundary
 * record (the exact request body and the provider's answer) and every storage
 * path inside the diagnostics are removed; its summary (counts, hashes,
 * statuses) stays. Owner decision for this section (V4.06 spec): the engine's
 * analysis, scenes and final prompts ARE shown here, to admins only.
 */

export type { AdminGenAutomation } from "@/lib/admin-generation-types";

export type AdminAutomationLoad =
  | { ok: true; automation: AdminGenAutomation; workspaceId: string; ownerId: string | null }
  | { ok: false; status: 404 | 503; error: "not_found" | "not_grovshot" | "unavailable" };

/** The two existing readers, injectable for tests. Each returns ONE run or null. */
export type AutomationReaders = {
  lifestyle: (supabase: Client, runId: string) => Promise<ShotRunView | null>;
  v2: (supabase: Client, runId: string) => Promise<V2RunView | null>;
};
export const AUTOMATION_READERS: AutomationReaders = {
  lifestyle: async (s, id) => (await readShotRuns(s, { ids: [id], limit: 1 }))[0] ?? null,
  v2: async (s, id) => (await readRecentRuns(s, { ids: [id], limit: 1 }))[0] ?? null,
};

/** Keys whose values are raw provider traffic or storage locations — dropped at any depth. */
const DROP_KEYS = new Set(["boundary", "path", "paths", "storage_path", "provider_request", "provider_response", "provider_output"]);

/**
 * A deep copy without raw payloads or storage paths: dropped keys go, and any
 * string that is a storage key of this workspace (`{workspace}/…`) or a signed
 * storage URL becomes null. Exported for the tests.
 */
export function scrubDiagnostics(value: unknown, workspaceId: string, depth = 0): unknown {
  if (depth > 40) return null;
  if (typeof value === "string") {
    if (value.startsWith(`${workspaceId}/`) || /\/storage\/v1\/object\/sign\//.test(value) || /[?&]token=/.test(value)) return null;
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => scrubDiagnostics(v, workspaceId, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DROP_KEYS.has(k)) continue;
      out[k] = scrubDiagnostics(v, workspaceId, depth + 1);
    }
    return out;
  }
  return value;
}

export const automationFileUrl = (token: string) => `/api/admin/generations/file?t=${encodeURIComponent(token)}&v=thumb`;

type JobRow = { id: string; workspace_id: string; user_id: string | null; tool_mode: string | null; prompt_origin: string | null; settings: Record<string, unknown> | null };
type RunRow = { id: string; workspace_id: string | null; run_kind: string; pipeline: string | null };

export async function loadAdminAutomation(
  supabase: Client, jobId: string, adminUserId: string, key: Buffer, nowS: number,
  readers: AutomationReaders = AUTOMATION_READERS,
): Promise<AdminAutomationLoad> {
  if (!ADMIN_GEN_UUID.test(jobId)) return { ok: false, status: 404, error: "not_found" };
  const { data: jobData } = await supabase.from("generation_jobs")
    .select("id, workspace_id, user_id, tool_mode, prompt_origin, settings").eq("id", jobId).maybeSingle();
  const job = jobData as unknown as JobRow | null;
  if (!job || !ADMIN_GEN_UUID.test(job.workspace_id)) return { ok: false, status: 404, error: "not_found" };
  // Only GrovShot, by the job's stored tool (the same rule the details call uses).
  if (toolOf(job) !== "grovshot") return { ok: false, status: 404, error: "not_grovshot" };

  const ws = job.workspace_id;
  const none = { ok: true as const, automation: { kind: "none" as const }, workspaceId: ws, ownerId: job.user_id ?? null };
  const runId = job.settings && typeof job.settings.run_id === "string" ? job.settings.run_id : null;
  // The earlier GrovShot (a prompt session, no run) recorded no automation run.
  if (!runId || !ADMIN_GEN_UUID.test(runId)) return none;

  const { data: runData } = await supabase.from("ai_engine_runs")
    .select("id, workspace_id, run_kind, pipeline:input->>pipeline").eq("id", runId).maybeSingle();
  const row = runData as unknown as RunRow | null;
  // Missing, another workspace's, or not a GrovShot run: never shown as this job's.
  if (!row || row.workspace_id !== ws || (row.run_kind !== "grovshot" && row.run_kind !== "grovshot_test")) return none;

  const exp = nowS + FILE_TOKEN_TTL_S;
  const fileUrl = (b: "g" | "p", p: string, k: "o" | "r") => automationFileUrl(sealFileClaim({ v: 1, u: adminUserId, j: job.id, w: ws, b, p, k, e: exp }, key));

  if (row.pipeline === "lifestyle") {
    const run = await readers.lifestyle(supabase, runId).catch(() => null);
    // The row exists but could not be read: say so, never "no recorded run".
    if (!run) return { ok: false, status: 503, error: "unavailable" };
    const photos = run.input.photos.map((ph) => ({
      n: ph.n, path: "", url: safeWorkspacePath(ph.path, ws) ? fileUrl("p", ph.path, "r") : null,
    }));
    const shots = run.shots.map((sh) => ({
      ...sh,
      path: null,
      imageUrl: sh.path && safeWorkspacePath(sh.path, ws) ? fileUrl("g", sh.path, "o") : null,
      rounds: sh.rounds.map((r) => scrubDiagnostics(r, ws) as Record<string, unknown>),
    }));
    const clean: ShotRunView = {
      ...run,
      progress: scrubDiagnostics(run.progress, ws) as Record<string, unknown>,
      input: { ...run.input, photos, userPlan: scrubDiagnostics(run.input.userPlan, ws), models: run.input.models },
      pin: null,
      card: { value: scrubDiagnostics(run.card.value, ws), errors: run.card.errors },
      plan: { shots: scrubDiagnostics(run.plan.shots, ws) as unknown[], violations: scrubDiagnostics(run.plan.violations, ws), conflicts: scrubDiagnostics(run.plan.conflicts, ws), errors: run.plan.errors },
      product: scrubDiagnostics(run.product, ws),
      scenes: scrubDiagnostics(run.scenes, ws),
      shots,
    };
    return { ok: true, automation: { kind: "lifestyle", run: clean }, workspaceId: ws, ownerId: job.user_id ?? null };
  }

  const run = await readers.v2(supabase, runId).catch(() => null);
  if (!run) return { ok: false, status: 503, error: "unavailable" };
  // Test images are signed storage URLs: never to the browser here.
  const clean: V2RunView = { ...run, results: [] };
  return { ok: true, automation: { kind: "v2", run: scrubDiagnostics(clean, ws) as V2RunView }, workspaceId: ws, ownerId: job.user_id ?? null };
}
