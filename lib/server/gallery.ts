import "server-only";
import { customerPrompt, promptOrigin } from "@/lib/generation-prompt";
import { galleryModes, galleryToolForOperation, isGalleryTool, type GalleryToolId } from "@/lib/gallery-tools";
import { QUALITIES } from "@/lib/ai/types";
import { GALLERY_PAGE_MAX, GALLERY_PAGE_SIZE, LIBRARY_PAGE_MAX } from "@/lib/gallery-page";
import type { Client } from "@/lib/services/workspace";
import { grovshotPrices, grovshotRegenPrice, type GrovshotPrices } from "@/lib/server/tool-prices";
import { rpcStates } from "@/lib/server/trial-watermark/rpc";
import type { GalleryTrial } from "@/lib/trial-watermark/types";

/**
 * GENERATION GALLERY — the one server-side projection every gallery surface
 * uses. One card per generated IMAGE (asset), newest first, keyset-paginated.
 *
 * PROMPT SAFETY is enforced here, not by trust downstream: the only prompt
 * text projected is the customer's OWN (lib/generation-prompt.ts — a job
 * the database marks prompt_origin = 'custom', without the app's "AVOID:"
 * line). Engine and tool jobs project null (the preview says „Ujęcie
 * zaprojektowane przez GrovBase.”); the concept's engine-written
 * description and the encrypted engine prompt are never selected.
 */

export type GallerySessionType = "advertising" | "lifestyle";

export type GalleryItem = {
  generationId: string;
  assetId: string;
  path: string;
  url: string;
  /** Small derivative for grids; equals `url` for pre-derivative assets. */
  thumbUrl: string;
  /**
   * FALSE when `thumbUrl` is really the original — an asset made before the
   * generator started writing derivatives. The library uses this to trickle a
   * backfill through `/api/library/thumb` for what is actually on screen,
   * rather than scanning the whole history on a schedule.
   */
  hasThumb: boolean;
  /**
   * Mid-size derivative for the lightbox (~1400px). Falls back to `url` — the
   * full original — for assets that have none, so opening a preview always
   * works; it is only the byte count that differs.
   */
  previewUrl: string;
  /**
   * What the file is. A video tile paints `thumbUrl` as its poster when one
   * exists; nothing in this codebase writes video posters yet, so for video
   * `hasThumb` is honestly false and the tile shows a placeholder rather than
   * pulling the whole file down to show a first frame.
   */
  assetType: "image" | "video";
  /** Seconds, for the badge on a video tile. Null when unknown. */
  durationSec: number | null;
  width: number | null;
  height: number | null;
  ratio: string | null;
  resolution: string | null;
  /** Render quality from the job's settings, when the model has the knob. */
  quality: string | null;
  /** Images the job asked for (all its assets share these figures). */
  quantity: number | null;
  /** Credits the job actually charged, after any partial refund. */
  credits: number | null;
  /**
   * How long the render actually took, in milliseconds, straight from the
   * job. NULL for jobs written before this was recorded — the details view
   * then omits the figure rather than guessing one.
   */
  latencyMs: number | null;
  /** How many product references / inspiration photos the job carried —
   *  counts only; the thumbnails are signed on demand by the details view. */
  referenceCount: number;
  inspirationCount: number;
  /** The feature that produced it ("image_retouch"), when it was not the
   *  plain generator. */
  operation: string | null;
  /** Customer-facing model display name. */
  model: string | null;
  /** Model id, so quotes (e.g. regeneration) price the REAL model. */
  modelId: string | null;
  product: string | null;
  sessionType: GallerySessionType | null;
  origin: "engine" | "custom" | null;
  /** The customer's OWN prompt („Stwórz zdjęcie”), else null — never engine text. */
  prompt: string | null;
  favorite: boolean;
  note: string | null;
  createdAt: string;
  /**
   * The trial watermark state of this file (locked / unlocked / expired /
   * unavailable), or null for an ordinary image — and null when the state
   * could not be read, so a failed read shows a plain tile. It only decides
   * what the tile OFFERS; the unlock route judges everything again.
   */
  trial: GalleryTrial | null;
  /**
   * GrovBase Shot (lifestyle): the order and shot this image belongs to — from
   * server-written job/asset rows — and the price of one more generation at
   * the job's model and quality ("Wygeneruj ponownie · N kr."). The route
   * re-checks everything (ownership, current price) before anything is paid.
   */
  grovshot?: { runId: string; shot: number; price: number | null } | null;
};

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A GrovBase Shot lifestyle image: its order, shot and one regeneration's price. */
function grovshotOf(
  meta: { pipeline?: string | null; shot?: number | null } | null,
  job: { settings?: Record<string, unknown> | null; resolution?: string | null; ai_models?: { pricing?: unknown } | null } | null | undefined,
  prices: GrovshotPrices | null,
): GalleryItem["grovshot"] {
  if (meta?.pipeline !== "lifestyle") return null;
  const runId = job?.settings?.run_id;
  const shot = Number(meta.shot ?? job?.settings?.shot);
  if (typeof runId !== "string" || !RUN_ID.test(runId) || !Number.isInteger(shot) || shot < 1 || shot > 10) return null;
  // Pricing V3: the same single-shot regeneration price the server charges
  // (startShotRegen); the model's table only while those rows are missing.
  const pricing = job?.ai_models?.pricing;
  const unit = (prices ? grovshotRegenPrice(prices, job?.resolution) : null)
    ?? (pricing && typeof pricing === "object" && job?.resolution ? (pricing as Record<string, unknown>)[job.resolution] : null);
  return { runId, shot, price: typeof unit === "number" && unit > 0 ? unit : null };
}

/** The modes a gallery request is limited to: its tool's (named, or found by
 *  its legacy operation) — null for the Library. Never a list from a caller. */
export function galleryScope(filter: { tool?: GalleryToolId | null; operation?: string | null }): string[] | null {
  const tool = filter.tool && isGalleryTool(filter.tool) ? filter.tool : galleryToolForOperation(filter.operation);
  return tool ? galleryModes(tool) : null;
}

export type GalleryPage = { items: GalleryItem[]; nextCursor: string | null };

export type GalleryFilter = {
  cursor?: string | null;
  limit?: number;
  sessionType?: GallerySessionType | null;
  favorite?: boolean;
  /** Case-insensitive product-name match. */
  q?: string | null;
  /** "desc" = newest first (default), "asc" = oldest first. */
  order?: "desc" | "asc";
  /** A TOOL's gallery (lib/gallery-tools.ts): only the results of its modes
   *  (`generation_jobs.tool_mode`, 0169), filtered in the query. Absent (and
   *  no tool operation): every result of the workspace — the Library. */
  tool?: GalleryToolId | null;
  /** Legacy: a tool's operation ("image_retouch") — resolved to its tool
   *  through the same mapping; "none" excludes every tool job. */
  operation?: string | null;
  /**
   * "image" or "video" — the library's two shelves.
   *
   * Applied to the FETCHED WINDOW rather than to the query, because the
   * column lives on the embedded assets and PostgREST would have to inner-join
   * the embed to filter on it, which changes what a page of GENERATIONS means.
   * The window is 20–48 rows; narrowing it in memory costs nothing and keeps
   * the cursor honest (it still advances through the full window, exactly as
   * the product-name search below does).
   */
  assetType?: "image" | "video" | null;
  /** The LIBRARY's numbered pages: up to LIBRARY_PAGE_MAX per page (never a
   *  tool's gallery), and the shelf's asset type is filtered in the query so
   *  one page really holds `limit` results of that type. */
  library?: boolean;
  /** Only the results of these jobs (an in-progress tile turning into its
   *  result, Generacje w toku V2). At most 30. */
  jobIds?: string[];
};

const SELECT_BASE = `
  id, favorite, user_note, created_at,
  products(name),
  generation_assets(id, storage_path, width, height, asset_type, metadata),
  generation_jobs!inner(
    aspect_ratio, resolution, prompt_origin, prompt_text, prompt_id, status, model_id, settings,
    quantity, credits_charged, reference_image_ids, latency_ms,
    ai_models(display_name, name, pricing),
    prompt_sessions(session_type)
  )
`;

type Row = {
  id: string;
  favorite: boolean;
  user_note: string | null;
  created_at: string;
  products: { name: string } | null;
  generation_assets: {
    id: string; storage_path: string; width: number | null; height: number | null;
    asset_type: "image" | "video" | "text";
    metadata: { thumb?: string | null; preview?: string | null; duration?: number | null; pipeline?: string | null; shot?: number | null } | null;
  }[];
  generation_jobs: {
    aspect_ratio: string | null;
    resolution: string | null;
    prompt_origin: string | null;
    prompt_text: string | null;
    prompt_id: string | null;
    status: string;
    model_id: string | null;
    settings: {
      quality?: unknown; reference_paths?: unknown; inspiration_paths?: unknown;
      inspiration_count?: unknown; operation?: unknown; negative?: unknown;
    } | null;
    quantity: number | null;
    credits_charged: number | null;
    reference_image_ids: string[] | null;
    latency_ms: number | null;
    ai_models: { display_name: string | null; name: string; pricing?: unknown } | null;
    prompt_sessions: { session_type: string | null } | null;
  } | null;
};

/**
 * A cursor is "<created_at>|<id>". Cursors minted before the id half existed
 * (or handed in by a client mid-deploy) carry only the timestamp, and those
 * still page correctly — just without the tie-break.
 */
function parseCursor(cursor: string): { at: string; id: string | null } {
  const cut = cursor.lastIndexOf("|");
  if (cut < 0) return { at: cursor, id: null };
  return { at: cursor.slice(0, cut), id: cursor.slice(cut + 1) || null };
}

export async function listGalleryItems(
  supabase: Client, workspaceId: string, filter: GalleryFilter = {},
): Promise<GalleryPage> {
  const library = filter.library === true && !filter.tool && !filter.operation;
  const limit = Math.min(Math.max(filter.limit ?? GALLERY_PAGE_SIZE, 1), library ? LIBRARY_PAGE_MAX : GALLERY_PAGE_MAX);
  const bySession = filter.sessionType === "advertising" || filter.sessionType === "lifestyle";
  const asc = filter.order === "asc";
  // The Library's shelf type in the query: a generation without an asset of
  // that type does not take a slot of the page.
  const byType = library && (filter.assetType === "image" || filter.assetType === "video");

  // Session filter needs the whole chain to exist — inner joins narrow it.
  let select = bySession ? SELECT_BASE.replace("prompt_sessions(", "prompt_sessions!inner(") : SELECT_BASE;
  if (byType) select = select.replace("generation_assets(", "generation_assets!inner(");
  let query = supabase
    .from("generations")
    .select(select as typeof SELECT_BASE)
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: asc })
    .limit(limit + 1);
  if (bySession) query = query.eq("generation_jobs.prompt_sessions.session_type", filter.sessionType!);
  // GALLERY PER TOOL. Every tool's jobs live in one table; a tool's gallery
  // asks for ITS modes (all of its tabs together) and the database filters,
  // so the page, the cursor and the counts never leave the tool. No tool:
  // the Library — everything. "none" (legacy): nothing a feature claimed.
  const modes = galleryScope(filter);
  if (modes) query = query.in("generation_jobs.tool_mode", modes);
  else if (filter.operation === "none") query = query.is("generation_jobs.settings->>operation", null);
  else if (filter.operation) query = query.eq("generation_jobs.settings->>operation", filter.operation);
  if (byType) query = query.eq("generation_assets.asset_type", filter.assetType!);
  if (filter.favorite) query = query.eq("favorite", true);
  if (filter.jobIds) query = query.in("job_id", filter.jobIds.slice(0, 30));
  // KEYSET, ON THE KEY THE INDEX WAS BUILT FOR. `generations_ws_created_idx`
  // is (workspace_id, created_at desc, id desc); paginating on created_at
  // ALONE silently drops every row that ties on the boundary timestamp —
  // rows written in one transaction share `now()`, so a batch insert could
  // lose an image from the gallery permanently, with no error anywhere. The
  // cursor therefore carries both halves and compares them as a pair.
  query = query.order("id", { ascending: asc });
  if (filter.cursor) {
    const { at, id } = parseCursor(filter.cursor);
    const cmp = asc ? "gt" : "lt";
    // The values are QUOTED. A timestamptz renders as
    // "2026-08-26T12:34:56.789012+00:00" — dots, colons and a plus, all of
    // which are reserved inside a PostgREST `or(...)` expression. Quoting is
    // the documented way to hand such a value over intact, and it costs
    // nothing for the uuid.
    const q = (v: string) => `"${v.replace(/"/g, "")}"`;
    query = id
      ? query.or(`created_at.${cmp}.${q(at)},and(created_at.eq.${q(at)},id.${cmp}.${q(id)})`)
      : query[cmp]("created_at", at);
  }

  const { data, error } = await query;
  if (error || !data) return { items: [], nextCursor: null };

  let rows = data as unknown as Row[];
  const hasMore = rows.length > limit;
  rows = rows.slice(0, limit);
  // The cursor must advance through the FULL fetched window — deriving it
  // from the q-filtered subset would stall pagination on a sparse match.
  const last = rows.length > 0 ? rows[rows.length - 1] : null;
  const pageEnd = last ? `${last.created_at}|${last.id}` : null;

  // Product-name search is applied to the fetched window (names are not
  // indexed for ilike through the embed) — the client widens by paging.
  const q = filter.q?.trim().toLowerCase();
  if (q) {
    rows = rows.filter((r) =>
      (r.products?.name ?? "").toLowerCase().includes(q)
      || (r.generation_jobs?.ai_models?.display_name ?? r.generation_jobs?.ai_models?.name ?? "").toLowerCase().includes(q)
      || (customerPrompt(r.generation_jobs) ?? "").toLowerCase().includes(q));
  }

  // ONE batched signing call for everything on the page (originals + thumbs).
  const paths = new Set<string>();
  for (const r of rows) {
    for (const a of r.generation_assets ?? []) {
      paths.add(a.storage_path);
      if (a.metadata?.thumb) paths.add(a.metadata.thumb);
      if (a.metadata?.preview) paths.add(a.metadata.preview);
    }
  }
  const signedMap = new Map<string, string>();
  if (paths.size > 0) {
    const { data: signed } = await supabase.storage
      .from("generation-assets").createSignedUrls([...paths], 3600);
    signed?.forEach((s) => { if (s.signedUrl && s.path) signedMap.set(s.path, s.signedUrl); });
  }

  const items: GalleryItem[] = [];
  const shotPrices = await grovshotPrices(supabase).catch(() => null);
  for (const r of rows) {
    const job = r.generation_jobs;
    if (job && job.status !== "completed") continue;
    const model = job?.ai_models ? (job.ai_models.display_name || job.ai_models.name) : null;
    const st = job?.prompt_sessions?.session_type;
    // The customer's own words only (lib/generation-prompt.ts).
    const origin: GalleryItem["origin"] = promptOrigin(job);
    const prompt = customerPrompt(job);
    const listLen = (v: unknown) => Array.isArray(v) ? v.length : 0;
    // Paths first (every job since the catalogue was dropped), the legacy
    // product-image ids as the fallback for older rows.
    const referenceCount = listLen(job?.settings?.reference_paths) || listLen(job?.reference_image_ids);
    const inspirationCount = listLen(job?.settings?.inspiration_paths)
      || (typeof job?.settings?.inspiration_count === "number" ? job.settings.inspiration_count : 0);
    for (const a of r.generation_assets ?? []) {
      const url = signedMap.get(a.storage_path);
      if (!url) continue;
      // "text" assets are not something a gallery shows.
      const assetType = a.asset_type === "video" ? "video" : "image";
      if (a.asset_type === "text") continue;
      if (filter.assetType && filter.assetType !== assetType) continue;
      const thumbUrl = (a.metadata?.thumb && signedMap.get(a.metadata.thumb)) || url;
      items.push({
        generationId: r.id,
        assetId: a.id,
        path: a.storage_path,
        url,
        thumbUrl,
        hasThumb: thumbUrl !== url,
        previewUrl: (a.metadata?.preview && signedMap.get(a.metadata.preview)) || url,
        assetType,
        durationSec: typeof a.metadata?.duration === "number" ? a.metadata.duration : null,
        width: a.width,
        height: a.height,
        ratio: job?.aspect_ratio ?? null,
        resolution: job?.resolution ?? null,
        quality: typeof job?.settings?.quality === "string" && (QUALITIES as readonly string[]).includes(job.settings.quality)
          ? job.settings.quality : null,
        quantity: typeof job?.quantity === "number" ? job.quantity : null,
        credits: typeof job?.credits_charged === "number" ? job.credits_charged : null,
        latencyMs: typeof job?.latency_ms === "number" ? job.latency_ms : null,
        referenceCount,
        inspirationCount,
        operation: typeof job?.settings?.operation === "string" ? job.settings.operation : null,
        model,
        modelId: job?.model_id ?? null,
        product: r.products?.name ?? null,
        sessionType: st === "advertising" || st === "lifestyle" ? st : null,
        origin,
        prompt,
        favorite: r.favorite,
        note: r.user_note,
        createdAt: r.created_at,
        trial: null,
        grovshot: grovshotOf(a.metadata, job, shotPrices),
      });
    }
  }

  // TRIAL WATERMARK — ONE state read for the whole page, after projection
  // (never one per tile). Only the assets of the caller's own workspaces
  // come back; anything else, or a failed read, stays `null`.
  const states = await rpcStates(supabase, items.map((i) => i.assetId));
  if (states.ok && states.data.length > 0) {
    const byAsset = new Map(states.data.map((s) => [s.assetId, s]));
    for (const item of items) {
      const s = byAsset.get(item.assetId);
      if (s) item.trial = { state: s.state, expiresAt: s.expiresAt, daysLeft: s.daysLeft };
    }
  }

  return {
    items,
    nextCursor: hasMore ? pageEnd : null,
  };
}

/**
 * ULUBIONE V2 — how many liked pictures the Library holds, for the counter
 * beside „Tylko ulubione”. Counted by the database over the WHOLE shelf
 * (the same rule the grid uses: completed jobs, this asset type), never from
 * the tiles that happen to be loaded. Null when it cannot be read — the
 * counter is then left out rather than wrong.
 */
export async function countFavoriteAssets(
  supabase: Client, workspaceId: string, assetType: "image" | "video",
): Promise<number | null> {
  const { count, error } = await supabase
    .from("generation_assets")
    .select("id, generations!inner(workspace_id, favorite, generation_jobs!inner(status))", { count: "exact", head: true })
    .eq("asset_type", assetType)
    .eq("generations.workspace_id", workspaceId)
    .eq("generations.favorite", true)
    .eq("generations.generation_jobs.status", "completed");
  return error ? null : count ?? 0;
}

/**
 * GENERATOR UX V3 — "Wyniki (24)": how many results a tool's gallery holds,
 * for the phone's Utwórz / Wyniki switch. Counted by the database over the
 * same set the gallery pages through (this workspace, the tool's own
 * operation — or every result for the generator, which passes none), never
 * from the tiles that happen to be loaded. Null when it cannot be read: the
 * switch then shows no number rather than a wrong one.
 */
export async function countGalleryResults(
  supabase: Client, workspaceId: string, operation: string | null, tool: GalleryToolId | null = null,
): Promise<number | null> {
  let query = supabase
    .from("generation_assets")
    .select("id, generations!inner(workspace_id, generation_jobs!inner(status, settings))", { count: "exact", head: true })
    .in("asset_type", ["image", "video"])
    .eq("generations.workspace_id", workspaceId)
    .eq("generations.generation_jobs.status", "completed");
  // The same scope as the gallery's own pages (one rule, galleryScope).
  const modes = galleryScope({ tool, operation });
  if (modes) query = query.in("generations.generation_jobs.tool_mode", modes);
  else if (operation === "none") query = query.is("generations.generation_jobs.settings->>operation", null);
  else if (operation) query = query.eq("generations.generation_jobs.settings->>operation", operation);
  const { count, error } = await query;
  return error ? null : count ?? 0;
}
