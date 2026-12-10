import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Client } from "@/lib/services/workspace";
import { customerPrompt } from "@/lib/generation-prompt";
import { retouchedJobId } from "@/lib/thumbnail/reuse";
import { serverSecret } from "@/lib/server/server-token";
import { sniff } from "@/lib/ice/sniff";
import type {
  AdminGenTool, AdminGenRefKind, AdminGenOutput, AdminGenReference, AdminGenerationDetails,
} from "@/lib/admin-generation-types";

/**
 * ADMIN GENERATION INSPECTOR (V4.05) — what a global admin may see of ONE
 * generation job, for quality control and technical support.
 *
 * WHO. Only `profiles.role = 'admin'` (the column a trigger guards against
 * self-escalation — never `user_metadata`), re-checked on EVERY request: the
 * details call and each single file. The admin's own session reads the rows
 * and the files, so the database's RLS (`is_admin()`) and the storage
 * policies decide too; nothing here uses a privileged key.
 *
 * WHAT. Only recorded facts:
 *   - outputs: this job's generation assets and, for a GrovShot order, the
 *     other jobs of the SAME recorded run (`settings.run_id`) — or, for the
 *     older GrovShot, the same prompt session — in the same workspace;
 *   - references: the photos the job RECORDED it used (the same relations
 *     the customer's own "sources" view reads), under the job's own
 *     workspace prefix — never matched by date, name or similarity;
 *   - prompt: ONLY for „Stwórz zdjęcie” (the customer's own text, the rule in
 *     `lib/generation-prompt.ts`). The engine's prompts, Product Lock, the
 *     provider payload (`settings.provider_request/output`) and the raw error
 *     text never leave this module.
 *
 * FILES. The browser never holds a storage path or a signed storage URL. Each
 * file is named by an opaque token: AES-256-GCM over {admin, job, workspace,
 * bucket, path}, valid 15 minutes, for this admin only. The file route opens
 * it, re-checks the role, re-reads the job (it must still sit in that
 * workspace) and streams the bytes with `private, no-store`.
 */

export const ADMIN_GEN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const FILE_TOKEN_TTL_S = 15 * 60;
const MAX_SET_JOBS = 40;
const MAX_OUTPUTS = 48;
const MAX_REFERENCES = 16;
const MAX_TOKEN_CHARS = 2048;

export const ADMIN_GEN_BUCKETS = { g: "generation-assets", p: "product-images" } as const;
type BucketKey = keyof typeof ADMIN_GEN_BUCKETS;

export type {
  AdminGenTool, AdminGenRefKind, AdminGenFile, AdminGenOutput, AdminGenReference, AdminGenerationDetails,
} from "@/lib/admin-generation-types";

// ─────────────────────────────── access ───────────────────────────────

export type AdminGate =
  | { ok: true; userId: string }
  | { ok: false; status: 401 | 403; error: "unauthenticated" | "forbidden" | "step_up" };

/**
 * The server-side gate for both routes. `loginGate` is the admin layout's own
 * step-up check (`enforceLoginSecurity`), injected so tests can drive it.
 */
export async function adminGate(supabase: Client, loginGate: (s: Client) => Promise<string | null>): Promise<AdminGate> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, status: 401, error: "unauthenticated" };
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (profile?.role !== "admin") return { ok: false, status: 403, error: "forbidden" };
  if (await loginGate(supabase)) return { ok: false, status: 403, error: "step_up" };
  return { ok: true, userId: user.id };
}

// ─────────────────────────────── file tokens ───────────────────────────────

/** What a file token carries. Never sent in clear: sealed with AES-256-GCM. */
export type FileClaim = {
  v: 1;
  /** admin user id the token was issued to */
  u: string;
  /** the inspected job (authorisation is re-read from it) */
  j: string;
  /** the job's workspace at issue time */
  w: string;
  b: BucketKey;
  /** original */
  p: string;
  /** stored grid derivative, when the asset has one */
  t?: string;
  /** stored lightbox derivative, when the asset has one */
  pv?: string;
  /** output or reference (audit metadata only) */
  k: "o" | "r";
  /** expiry, epoch seconds */
  e: number;
};

/** The sealing key, derived from the server secret with its own label. Null = feature unavailable. */
export function fileTokenKey(): Buffer | null {
  const secret = serverSecret();
  if (!secret) return null;
  return createHash("sha256").update(`grovbase-admin-generation-file:v1:${secret}`).digest();
}

export function sealFileClaim(claim: FileClaim, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(claim), "utf8"), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
}

/** A storage key inside one workspace's own area — the same rule as the customer's sources view. */
export function safeWorkspacePath(p: unknown, workspaceId: string): p is string {
  return typeof p === "string" && p.length <= 300 && p.startsWith(`${workspaceId}/`)
    && !p.includes("..") && /^[\w\-./]+$/.test(p);
}

/** Opens and fully validates a token; null on ANY doubt (forged, altered, expired, malformed). */
export function openFileClaim(token: unknown, key: Buffer, nowS: number): FileClaim | null {
  if (typeof token !== "string" || token.length < 40 || token.length > MAX_TOKEN_CHARS) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
  let claim: unknown;
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 12 + 16 + 2) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    claim = JSON.parse(plain.toString("utf8"));
  } catch {
    return null;
  }
  if (!claim || typeof claim !== "object") return null;
  const c = claim as Record<string, unknown>;
  if (c.v !== 1) return null;
  if (typeof c.u !== "string" || !ADMIN_GEN_UUID.test(c.u)) return null;
  if (typeof c.j !== "string" || !ADMIN_GEN_UUID.test(c.j)) return null;
  if (typeof c.w !== "string" || !ADMIN_GEN_UUID.test(c.w)) return null;
  if (c.b !== "g" && c.b !== "p") return null;
  if (c.k !== "o" && c.k !== "r") return null;
  if (typeof c.e !== "number" || !Number.isFinite(c.e) || c.e <= nowS) return null;
  if (!safeWorkspacePath(c.p, c.w)) return null;
  if (c.t !== undefined && !safeWorkspacePath(c.t, c.w)) return null;
  if (c.pv !== undefined && !safeWorkspacePath(c.pv, c.w)) return null;
  return c as FileClaim;
}

// ─────────────────────────────── details ───────────────────────────────

type Settings = Record<string, unknown>;
type JobRow = {
  id: string;
  workspace_id: string;
  user_id: string | null;
  status: string;
  credits_charged: number | null;
  created_at: string;
  tool_mode: string | null;
  prompt_origin: string | null;
  prompt_text: string | null;
  settings: Settings | null;
  reference_image_ids: string[] | null;
  prompt_id: string | null;
  prompt_session_id: string | null;
  products: { name: string | null } | null;
  workspaces: { name: string | null } | null;
};
type SiblingRow = { id: string; created_at: string; shot: unknown };
type AssetRow = {
  asset_type: string | null; storage_path: string; width: number | null; height: number | null;
  thumb: string | null; preview: string | null;
};
type GenRow = { job_id: string; created_at: string; generation_assets: AssetRow[] | null };

/** The tool a job belongs to — from its stored mode, else its stored operation (older rows). */
export function toolOf(job: Pick<JobRow, "tool_mode" | "prompt_origin" | "settings">): AdminGenTool {
  switch (job.tool_mode) {
    case "generator": return "generator";
    case "prompts": return "grovshot";
    case "retouch": return "retouch";
    case "ecommerce_thumbnail": return "thumbnail";
  }
  const op = job.settings?.operation;
  if (op === "image_retouch") return "retouch";
  if (op === "ecommerce_thumbnail") return "thumbnail";
  if (job.tool_mode == null && job.prompt_origin === "custom") return "generator";
  return "other";
}

/**
 * The prompt section: only „Stwórz zdjęcie / Własny prompt”, only the text the
 * customer typed (`customerPrompt` — origin 'custom', without the app's
 * "AVOID:" wrapper). Every other tool: no section at all.
 */
export function adminPrompt(job: Pick<JobRow, "tool_mode" | "prompt_origin" | "prompt_text" | "settings">): { text: string | null } | null {
  if (toolOf(job) !== "generator") return null;
  return { text: customerPrompt({ prompt_origin: job.prompt_origin, prompt_text: job.prompt_text, settings: job.settings }) };
}

const shotNumber = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 && n < 1000 ? n : null;
};

/** The loaded details plus the audit facts the route records (never sent to the browser). */
export type AdminGenerationLoad = { details: AdminGenerationDetails; workspaceId: string; ownerId: string | null };

/**
 * Everything the inspector shows for one job, or null when the job does not
 * exist (or RLS hides it). `key` seals the file tokens; `nowS` is epoch seconds.
 */
export async function loadAdminGeneration(
  supabase: Client, jobId: string, adminUserId: string, key: Buffer, nowS: number,
): Promise<AdminGenerationLoad | null> {
  if (!ADMIN_GEN_UUID.test(jobId)) return null;
  const { data: jobData } = await supabase
    .from("generation_jobs")
    .select("id, workspace_id, user_id, status, credits_charged, created_at, tool_mode, prompt_origin, prompt_text, settings, reference_image_ids, prompt_id, prompt_session_id, products(name), workspaces(name)")
    .eq("id", jobId)
    .maybeSingle();
  const job = jobData as unknown as JobRow | null;
  if (!job || !ADMIN_GEN_UUID.test(job.workspace_id)) return null;

  const ws = job.workspace_id;
  const settings: Settings = job.settings && typeof job.settings === "object" ? job.settings : {};
  const tool = toolOf(job);
  const exp = nowS + FILE_TOKEN_TTL_S;
  const seal = (b: BucketKey, p: string, k: "o" | "r", t?: string | null, pv?: string | null) => sealFileClaim({
    v: 1, u: adminUserId, j: job.id, w: ws, b, p, k, e: exp,
    ...(t && safeWorkspacePath(t, ws) ? { t } : {}),
    ...(pv && safeWorkspacePath(pv, ws) ? { pv } : {}),
  }, key);

  // ── the set: the other jobs of the same recorded GrovShot run / session ──
  let siblings: SiblingRow[] = [{ id: job.id, created_at: job.created_at, shot: settings.shot }];
  let setKind: "run" | "session" | null = null;
  if (tool === "grovshot") {
    const runId = typeof settings.run_id === "string" && /^[\w-]{1,64}$/.test(settings.run_id) ? settings.run_id : null;
    const base = supabase.from("generation_jobs").select("id, created_at, shot:settings->shot").eq("workspace_id", ws);
    const { data } = runId
      ? await base.eq("settings->>run_id", runId).order("created_at", { ascending: true }).limit(MAX_SET_JOBS)
      : job.prompt_session_id && ADMIN_GEN_UUID.test(job.prompt_session_id)
        ? await base.eq("prompt_session_id", job.prompt_session_id).eq("tool_mode", "prompts").order("created_at", { ascending: true }).limit(MAX_SET_JOBS)
        : { data: null };
    const rows = (data ?? []) as unknown as SiblingRow[];
    if (rows.length > 1 && rows.some((r) => r.id === job.id)) {
      siblings = rows;
      setKind = runId ? "run" : "session";
    }
  }
  siblings = [...siblings].sort((a, b) =>
    (shotNumber(a.shot) ?? 9999) - (shotNumber(b.shot) ?? 9999) || a.created_at.localeCompare(b.created_at));

  // ── outputs: one query for every job of the set ──
  const { data: genData } = await supabase
    .from("generations")
    .select("job_id, created_at, generation_assets(asset_type, storage_path, width, height, thumb:metadata->>thumb, preview:metadata->>preview)")
    .in("job_id", siblings.map((s) => s.id))
    .eq("workspace_id", ws)
    .order("created_at", { ascending: true });
  const gens = (genData ?? []) as unknown as GenRow[];
  const outputs: AdminGenOutput[] = [];
  let withoutResult = 0;
  for (const s of siblings) {
    const assets = gens.filter((g) => g.job_id === s.id).flatMap((g) => g.generation_assets ?? [])
      .filter((a) => (a.asset_type ?? "image") === "image" && safeWorkspacePath(a.storage_path, ws));
    if (assets.length === 0) withoutResult++;
    for (const a of assets) {
      if (outputs.length >= MAX_OUTPUTS) break;
      outputs.push({
        token: seal("g", a.storage_path, "o", a.thumb, a.preview),
        width: a.width ?? null, height: a.height ?? null,
        shot: setKind ? shotNumber(s.shot) : null,
        current: s.id === job.id,
      });
    }
  }

  const details: AdminGenerationDetails = {
    id: job.id,
    tool,
    status: job.status,
    credits: job.credits_charged ?? null,
    createdAt: job.created_at,
    workspace: job.workspaces?.name ?? null,
    product: job.products?.name ?? null,
    outputs,
    set: setKind ? { kind: setKind, jobs: siblings.length, withoutResult } : null,
    references: await loadReferences(supabase, job, settings, seal),
    prompt: adminPrompt(job),
  };
  return { details, workspaceId: ws, ownerId: job.user_id ?? null };
}

/**
 * The photos ONE job recorded it was made from — the customer sources view's
 * relations (app/api/generations/sources), read with the admin's session and
 * pinned to the job's OWN workspace prefix (from the row, never the client).
 */
async function loadReferences(
  supabase: Client, job: JobRow, settings: Settings,
  seal: (b: BucketKey, p: string, k: "o" | "r", t?: string | null, pv?: string | null) => string,
): Promise<AdminGenerationDetails["references"]> {
  const ws = job.workspace_id;
  const safe = (p: unknown): p is string => safeWorkspacePath(p, ws);
  const clean = (v: unknown, cap: number): string[] => Array.isArray(v) ? v.filter(safe).slice(0, cap) : [];

  let references = clean(settings.reference_paths, 10);
  const inspirations = clean(settings.inspiration_paths, 5);
  const marked = safe(settings.marked_path) ? settings.marked_path : null;

  // Catalogue-era rows remembered product-image ids, not paths.
  const imageIds = (job.reference_image_ids ?? []).filter((id) => ADMIN_GEN_UUID.test(id)).slice(0, 10);
  if (references.length === 0 && imageIds.length > 0) {
    const { data } = await supabase.from("product_images").select("id, storage_path").in("id", imageIds);
    const byId = new Map((data ?? []).map((r) => [r.id as string, r.storage_path as string]));
    references = clean(imageIds.map((id) => byId.get(id)), 10);
  }

  // Older GrovShot jobs: the prompt session's uploads, narrowed by the concept's recorded indices.
  let recovered = false;
  if (references.length === 0 && job.prompt_session_id && ADMIN_GEN_UUID.test(job.prompt_session_id)) {
    const { data: session } = await supabase.from("prompt_sessions").select("reference_paths")
      .eq("id", job.prompt_session_id).eq("workspace_id", ws).maybeSingle();
    const sessionPaths = clean(session?.reference_paths, 15);
    if (sessionPaths.length > 0) {
      let picked = sessionPaths;
      if (job.prompt_id && ADMIN_GEN_UUID.test(job.prompt_id)) {
        const { data: concept } = await supabase.from("generated_prompts").select("reference_indices")
          .eq("id", job.prompt_id).eq("workspace_id", ws).maybeSingle();
        const indices = (concept?.reference_indices ?? []) as number[];
        const byIndex = indices.map((n) => sessionPaths[n - 1]).filter((p): p is string => typeof p === "string");
        if (byIndex.length > 0) picked = byIndex;
      }
      references = picked.slice(0, 10);
      recovered = references.length > 0;
    }
  }

  // Miniaturka: photos carried in already retouched (`retouched:<job>`) and
  // the ones this run's own Packshot AI pass made (`retouched_paths`).
  const isThumbnail = settings.operation === "ecommerce_thumbnail";
  const rawRefs = Array.isArray(settings.reference_paths) ? settings.reference_paths as unknown[] : [];
  const carriedIds = isThumbnail ? rawRefs.map(retouchedJobId).filter((x): x is string => !!x && ADMIN_GEN_UUID.test(x)) : [];
  const fromRun = isThumbnail && settings.retouch === true && Array.isArray(settings.retouched_paths)
    ? (settings.retouched_paths as unknown[]).filter(safe).map((p) => p.split("/")[1] ?? "").filter((id) => ADMIN_GEN_UUID.test(id))
    : [];
  const retouchIds = [...new Set([...carriedIds, ...fromRun])].slice(0, 16);
  const retouched = new Map<string, { path: string; thumb: string | null; preview: string | null; width: number | null; height: number | null }>();
  if (retouchIds.length > 0) {
    const { data } = await supabase.from("generation_jobs")
      .select("id, operation:settings->>operation, generations(generation_assets(storage_path, width, height, thumb:metadata->>thumb, preview:metadata->>preview))")
      .in("id", retouchIds).eq("workspace_id", ws);
    for (const r of (data ?? []) as unknown as { id: string; operation: string | null; generations: { generation_assets: AssetRow[] | null }[] | null }[]) {
      if (r.operation !== "image_retouch") continue;
      const a = (r.generations ?? []).flatMap((g) => g.generation_assets ?? []).find((x) => safe(x.storage_path));
      if (a) retouched.set(r.id, { path: a.storage_path, thumb: a.thumb, preview: a.preview, width: a.width ?? null, height: a.height ?? null });
    }
  }

  const items: AdminGenReference[] = [];
  const seen = new Set<string>();
  const push = (kind: AdminGenRefKind, b: BucketKey, path: string, t?: string | null, pv?: string | null, w: number | null = null, h: number | null = null) => {
    const k = `${b}:${path}`;
    if (seen.has(k) || items.length >= MAX_REFERENCES) return;
    seen.add(k);
    items.push({ kind, token: seal(b, path, "r", t, pv), width: w, height: h });
  };
  for (const p of references) push("product", "p", p);
  for (const id of carriedIds) { const r = retouched.get(id); if (r) push("product", "g", r.path, r.thumb, r.preview, r.width, r.height); }
  for (const p of inspirations) push("inspiration", "p", p);
  if (marked) push("marked", "p", marked);
  for (const id of fromRun) { const r = retouched.get(id); if (r) push("retouched", "g", r.path, r.thumb, r.preview, r.width, r.height); }

  const known = Array.isArray(settings.reference_paths) || imageIds.length > 0 || recovered;
  return { known, items };
}

// ─────────────────────────────── one file ───────────────────────────────

export type FileVariant = "thumb" | "preview" | "full";
export const isFileVariant = (v: unknown): v is FileVariant => v === "thumb" || v === "preview" || v === "full";

export type ImageMime = "image/jpeg" | "image/png" | "image/webp" | "image/avif";
const IMAGE_MIMES = new Set<string>(["image/jpeg", "image/png", "image/webp", "image/avif"]);

export type FileResult =
  | { ok: true; mime: ImageMime; body: Blob | Uint8Array; length: number | null; claim: FileClaim; ownerId: string | null; derived: boolean }
  | { ok: false; status: 403 | 404 | 415; error: "invalid_token" | "not_found" | "file_missing" | "unsupported" };

export type Resize = (bytes: Uint8Array, edge: number) => Promise<Uint8Array>;

/**
 * One file for an admin, after the gate already passed. `resize` builds a
 * missing derivative in memory (never stored, never sent to a model).
 */
export async function loadAdminGenerationFile(
  supabase: Client, token: unknown, variant: FileVariant, adminUserId: string, key: Buffer, nowS: number,
  resize: Resize, edges: { thumb: number; preview: number },
): Promise<FileResult> {
  const claim = openFileClaim(token, key, nowS);
  // A token issued to another admin is as good as a forged one.
  if (!claim || claim.u !== adminUserId) return { ok: false, status: 403, error: "invalid_token" };

  // Re-authorise from the database, not from the token: the job must still
  // exist, visible to THIS session, and still sit in that workspace.
  const { data: jobRow } = await supabase.from("generation_jobs").select("id, workspace_id, user_id").eq("id", claim.j).maybeSingle();
  const job = jobRow as { id: string; workspace_id: string; user_id: string | null } | null;
  if (!job || job.workspace_id !== claim.w) return { ok: false, status: 404, error: "not_found" };

  const bucket = supabase.storage.from(ADMIN_GEN_BUCKETS[claim.b]);
  let stored = variant === "thumb" ? claim.t : variant === "preview" ? claim.pv : undefined;
  let { data: blob, error } = await bucket.download(stored ?? claim.p);
  // A derivative removed on its own (the original still there): build one from the original instead.
  if ((error || !blob) && stored) {
    stored = undefined;
    ({ data: blob, error } = await bucket.download(claim.p));
  }
  if (error || !blob) return { ok: false, status: 404, error: "file_missing" };
  const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
  const mime = sniff(head);
  if (!mime || !IMAGE_MIMES.has(mime)) return { ok: false, status: 415, error: "unsupported" };

  if (variant === "full" || stored) {
    return { ok: true, mime: mime as ImageMime, body: blob, length: blob.size, claim, ownerId: job.user_id, derived: false };
  }
  // No stored derivative (product photos never have one): a small copy, in memory.
  try {
    const out = await resize(new Uint8Array(await blob.arrayBuffer()), variant === "thumb" ? edges.thumb : edges.preview);
    return { ok: true, mime: "image/webp", body: out, length: out.byteLength, claim, ownerId: job.user_id, derived: true };
  } catch {
    return { ok: false, status: 415, error: "unsupported" };
  }
}

/** Headers for every private image this inspector serves. */
export function privateImageHeaders(mime: string, length: number | null, name: string): Record<string, string> {
  return {
    "Content-Type": mime,
    ...(length !== null ? { "Content-Length": String(length) } : {}),
    "Content-Disposition": `inline; filename="${name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80)}"`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
    "Cache-Control": "private, no-store, max-age=0",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}
