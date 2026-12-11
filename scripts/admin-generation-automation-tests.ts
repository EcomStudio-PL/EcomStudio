/**
 * V4.06 — ADMIN GENERATION INSPECTOR → „Przebieg automatyzacji”.
 *
 * A. Functional (inspector tests 1–12): GrovShot only by the stored tool,
 *    the job's OWN recorded run (lifestyle → RunView data, early template
 *    pipeline → GsV2RunCard data), the empty state, foreign / missing runs,
 *    an unreadable run is "unavailable" (never "none"), real data passed
 *    through unchanged, and what is removed (network boundary record,
 *    storage paths, signed URLs) — read with the REAL readers
 *    (readShotRuns / readRecentRuns) against a fake Supabase.
 * B. Security by role on the same fake, which enforces PROD's rules
 *    (is_admin() OR workspace member) on rows: guest, customer A (the
 *    order's owner), customer B, a workspace owner who is not an admin, a
 *    user_metadata "admin", an admin under step-up, an admin; and the file
 *    tokens it issues (this admin, this job, thumb).
 * C. Static guarantees of what ships (route, client, lazy loading, no
 *    writes, no analytics, the existing previews untouched, i18n).
 *
 * SYNTHETIC: no database, no provider, no storage. Run:
 *   npm run test:adminGenAutomation
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { adminGate, openFileClaim } from "@/lib/server/admin-generation";
import {
  loadAdminAutomation, scrubDiagnostics, AUTOMATION_READERS, type AutomationReaders,
} from "@/lib/server/admin-generation-automation";
import { P } from "@/lib/grovshot-v2/steps";
import type { Client } from "@/lib/services/workspace";
import pl from "@/lib/i18n/dictionaries/pl.json";
import en from "@/lib/i18n/dictionaries/en.json";
import de from "@/lib/i18n/dictionaries/de.json";

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail !== undefined ? `\n      ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 600)}` : ""}`);
}
const read = (p: string) => readFileSync(p, "utf8");
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

// ───────────────────────────── fixtures ─────────────────────────────
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = U(1), ADMIN2 = U(2), CUST_A = U(3), CUST_B = U(4), OWNER = U(5), META_ADMIN = U(6);
const WS_A = U(101), WS_B = U(102);
const RUN_LS = U(701), RUN_V2 = U(702), RUN_FOREIGN = U(703), RUN_THUMB = U(704), RUN_GONE = U(705);
const J = {
  ls: U(301), ls2: U(302), v2: U(303), v1: U(304), gen: U(305), ret: U(306), thumb: U(307),
  foreign: U(308), gone: U(309), notUuid: U(310), genWithRun: U(311), bJob: U(312),
};
type Row = Record<string, unknown>;
const p = (ws: string, rest: string) => `${ws}/${rest}`;
const PROMPT_1 = "Ujęcie 1 — termohigrometr na drewnianym parapecie, miękkie światło z lewej.\nPRODUCT LOCK: kształt, kolory, napisy bez zmian.";
const PROMPT_2 = "Ujęcie 2 — dłoń trzyma sondę, tło ogród, głębia ostrości.";
const SIGNED = "https://x.supabase.co/storage/v1/object/sign/generation-assets/a.png?token=SIGNED-SECRET";

const profiles: Row[] = [
  { id: ADMIN, role: "admin" }, { id: ADMIN2, role: "admin" }, { id: CUST_A, role: "user" },
  { id: CUST_B, role: "user" }, { id: OWNER, role: "user" }, { id: META_ADMIN, role: "user" },
];
const members: Record<string, string[]> = { [CUST_A]: [WS_A], [OWNER]: [WS_A], [CUST_B]: [WS_B], [META_ADMIN]: [WS_B] };
const job = (id: string, ws: string, user: string, tool_mode: string | null, settings: Row | null, extra: Row = {}): Row =>
  ({ id, workspace_id: ws, user_id: user, tool_mode, prompt_origin: tool_mode === "generator" ? "custom" : "ecomstudio", settings, ...extra });
const jobs: Row[] = [
  job(J.ls, WS_A, CUST_A, "prompts", { run_id: RUN_LS, shot: 1, engine: "grovshot_v2", provider_request: { secret: "PROVIDER-REQ" } }),
  job(J.ls2, WS_A, CUST_A, "prompts", { run_id: RUN_LS, shot: 2, engine: "grovshot_v2" }),
  job(J.v2, WS_A, CUST_A, "prompts", { run_id: RUN_V2, shot: 1, engine: "grovshot_v2" }),
  job(J.v1, WS_A, CUST_A, "prompts", {}, { prompt_session_id: U(401) }),
  job(J.gen, WS_A, CUST_A, "generator", { reference_paths: [] }),
  job(J.genWithRun, WS_A, CUST_A, "generator", { run_id: RUN_LS }),
  job(J.ret, WS_A, CUST_A, "retouch", { operation: "image_retouch" }),
  job(J.thumb, WS_A, CUST_A, "ecommerce_thumbnail", { operation: "ecommerce_thumbnail", run_id: RUN_THUMB }),
  job(J.foreign, WS_A, CUST_A, "prompts", { run_id: RUN_FOREIGN, shot: 1 }),
  job(J.gone, WS_A, CUST_A, "prompts", { run_id: RUN_GONE, shot: 1 }),
  job(J.notUuid, WS_A, CUST_A, "prompts", { run_id: "run-7f3a", shot: 1 }),
  job(J.bJob, WS_B, CUST_B, "prompts", { run_id: RUN_FOREIGN, shot: 1 }),
];
const photos = [p(WS_A, "prod/1.jpg"), p(WS_A, "prod/2.jpg"), p(WS_B, "evil/3.jpg")];
const card = { kategoria: "dom_i_ogrod", produkt: "Termohigrometr HTC-2", cechy: ["wyświetlacz LCD", "sonda 1,5 m"] };
const plan = { ujecia: [{ numer: 1, opis: "parapet" }, { numer: 2, opis: "ogród" }], konflikty: null };
const boundary = { v: 1, captured_at: "fetch", requests: [{ provider: "google", url: "https://generativelanguage.googleapis.com/v1beta/models/x:generateContent",
  headers: { "content-type": "application/json" }, body: { contents: [{ parts: [{ text: "RAW-REQUEST-BODY" }, { $image: 1 }] }] },
  response: { status: 200, body: { candidates: [{ content: "RAW-RESPONSE-BODY" }] } } }] };
const runs: Row[] = [
  { id: RUN_LS, run_kind: "grovshot", workspace_id: WS_A, user_id: CUST_A, status: "ok", error: null, created_at: "2026-12-10T10:00:00Z", duration_ms: 182_000,
    credits: 9, api_cost_usd_micros: 1_050_000, cost_unknown: 0, expected_outputs: 2, engine_version: "grovshot-lifestyle-1.1",
    progress: { stage: "done", planned: 2, recipe: "dom_ogrod", notes: [{ code: "ok" }], debug_path: p(WS_A, "tmp/x.json") },
    input: { pipeline: "lifestyle", photos, shots: 2, aspect_ratio: "4:5", resolution: "2K", description: "Termohigrometr z sondą.", notes: "",
      engine_version: "grovshot-lifestyle-1.1", kb: { version: 5 }, settings: { models: { card: { model: "claude-opus-5-5" } } }, reference_mode: "exact" } },
  { id: RUN_V2, run_kind: "grovshot", workspace_id: WS_A, user_id: CUST_A, status: "partial", error: null, created_at: "2026-11-04T10:00:00Z", duration_ms: 90_000,
    credits: 5, api_cost_usd_micros: 400_000, cost_unknown: 1, expected_outputs: 1, engine_version: "grovshot-v2", progress: { planned: 1, recipe: "base" },
    input: { photos: [p(WS_A, "prod/1.jpg")], shots: 1 } },
  { id: RUN_FOREIGN, run_kind: "grovshot", workspace_id: WS_B, user_id: CUST_B, status: "ok", error: null, created_at: "2026-12-01T10:00:00Z",
    duration_ms: 1, credits: 7, api_cost_usd_micros: 1, cost_unknown: 0, expected_outputs: 1, engine_version: "grovshot-lifestyle-1.1",
    progress: { planned: 1 }, input: { pipeline: "lifestyle", photos: [p(WS_B, "b/1.jpg")], shots: 1, description: "B PRIVATE" } },
  { id: RUN_THUMB, run_kind: "thumbnail", workspace_id: WS_A, user_id: CUST_A, status: "ok", progress: {}, input: {} },
];
const steps: Row[] = [
  { run_id: RUN_LS, position: P.validate, item_index: -1, status: "succeeded", output: { photo_shas: ["a", "b"], unit: 134000 } },
  { run_id: RUN_LS, position: P.card, item_index: 0, status: "succeeded", provider_slug: "anthropic", model: "claude-opus-5-5", input_tokens: 9000, output_tokens: 1200,
    cost_usd_micros: 272_000, cost_basis: "estimated", duration_ms: 31_000, output: { raw: card, errors: [], trace: { attempts: [{ provider: "anthropic", model: "claude-opus-5-5", in: 9000, out: 1200 }] }, boundary } },
  { run_id: RUN_LS, position: P.plan, item_index: 0, status: "succeeded", provider_slug: "anthropic", model: "claude-opus-5-5", cost_usd_micros: 419_000, cost_basis: "estimated",
    output: { raw: plan, errors: [], boundary } },
  { run_id: RUN_LS, position: P.write, item_index: 0, status: "succeeded", output: { raw: { produkt: "moduł produktu" } } },
  { run_id: RUN_LS, position: P.write, item_index: 10, status: "succeeded", output: { raw: { sceny: ["parapet", "ogród"] } } },
  { run_id: RUN_LS, position: P.write, item_index: 30, status: "succeeded", output: { shots: [
    { numer: 1, text: PROMPT_1, sha256: "s1", modules: ["product"], footer: "default", pattern: "hero", references: [1, 2] },
    { numer: 2, text: PROMPT_2, sha256: "s2", modules: ["scene"], footer: "default", pattern: "hand", references: [2] }] } },
  { run_id: RUN_LS, position: P.round, item_index: 0, status: "succeeded", provider_slug: "google", model: "gemini-3-pro-image", cost_usd_micros: 141_000, cost_basis: "estimated", duration_ms: 40_000,
    output: { ok: true, width: 1632, height: 2048, ms: 40_000, prompt: { sha256: "s1" }, references_sent: [{ n: 1, photo: 1, sha256: "a" }],
      references_prepared: [{ n: 1, photo: 1, path: p(WS_A, "prod/1.jpg"), source_sha256: "a" }], boundary, boundary_summary: { v: 1, requests: 1, images: 2, status: [200] },
      stage_checks: { plan_kept: true, prepared_matches_request: true }, quality: { delivery_status: "image_received", quality_status: "unverified" } } },
  { run_id: RUN_LS, position: P.settle, item_index: 0, status: "succeeded", output: { path: p(WS_A, `${J.ls}/1.png`) } },
  { run_id: RUN_LS, position: P.round, item_index: 5, status: "succeeded", output: { ok: true, width: 1632, height: 2048, boundary } },
  { run_id: RUN_LS, position: P.settle, item_index: 1, status: "succeeded", output: { path: p(WS_B, "steal/1.png") } },
  { run_id: RUN_V2, position: P.card, item_index: -1, status: "succeeded", provider_slug: "anthropic", model: "claude-sonnet-5-5", cost_usd_micros: 20_000, cost_basis: "estimated",
    output: { trace: { attempts: [{ provider: "anthropic", model: "claude-sonnet-5-5", in: 100, out: 50 }] } } },
  { run_id: RUN_V2, position: P.round, item_index: 0, status: "succeeded", output: { decision: "accept", candidates: [{ ok: true, verdict: "pass" }], boundary } },
  { run_id: RUN_V2, position: P.settle, item_index: 0, status: "succeeded", output: { path: p(WS_A, `${J.v2}/1.png`) } },
  { run_id: RUN_FOREIGN, position: P.settle, item_index: 0, status: "succeeded", output: { path: p(WS_B, "b/out.png") } },
];

// ───────────────────────────── fake Supabase with PROD's RLS ─────────────────────────────
type Ctx = { user: string | null; metadataRole?: string; ops: string[]; rpcs: string[]; storage: string[] };
const isAdmin = (c: Ctx) => !!c.user && profiles.some((r) => r.id === c.user && r.role === "admin");
const canSee = (c: Ctx, ws: unknown) => isAdmin(c) || (!!c.user && (members[c.user] ?? []).includes(String(ws)));
const jsonPath = (row: Row, col: string): unknown => {
  const m = /^(\w+)->>?(\w+)$/.exec(col);
  if (!m) return row[col];
  const v = (row[m[1]] as Row | null)?.[m[2]];
  return col.includes("->>") ? (v === undefined || v === null ? null : String(v)) : v;
};
function tableRows(c: Ctx, table: string): Row[] {
  switch (table) {
    case "profiles": return profiles.filter((r) => r.id === c.user || isAdmin(c));
    case "generation_jobs": return jobs.filter((j) => canSee(c, j.workspace_id));
    case "ai_engine_runs": return runs.filter((r) => canSee(c, r.workspace_id));
    case "ai_engine_step_runs": return steps.filter((s) => canSee(c, runs.find((r) => r.id === s.run_id)?.workspace_id));
    case "knowledge_rules": return [];
    default: return [];
  }
}
/** Applies PostgREST-style aliases in a select list ("pipeline:input->>pipeline"). */
function project(row: Row, sel: string): Row {
  const out: Row = { ...row };
  for (const part of sel.split(",").map((s) => s.trim())) {
    const m = /^(\w+):(\w+->>?\w+)$/.exec(part);
    if (m) out[m[1]] = jsonPath(row, m[2]);
  }
  return out;
}
function makeClient(c: Ctx): Client {
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let limit = Infinity;
    let sel = "*";
    const run = () => tableRows(c, table).filter((r) => filters.every((f) => f(r))).slice(0, limit).map((r) => project(r, sel));
    const write = (op: string) => () => { c.ops.push(`${op}:${table}`); return b; };
    const b = {
      select: (s?: string) => { sel = s ?? "*"; c.ops.push(`select:${table}`); return b; },
      eq: (col: string, v: unknown) => { filters.push((r) => jsonPath(r, col) === v); return b; },
      in: (col: string, vs: unknown[]) => { filters.push((r) => vs.includes(jsonPath(r, col))); return b; },
      or: () => b,
      order: () => b,
      limit: (n: number) => { limit = n; return b; },
      insert: write("insert"), update: write("update"), upsert: write("upsert"), delete: write("delete"),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (res: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: run(), error: null }).then(res),
    };
    return b;
  };
  return {
    auth: { getUser: async () => ({ data: { user: c.user ? { id: c.user, user_metadata: c.metadataRole ? { role: c.metadataRole } : {} } : null } }) },
    from,
    rpc: async (fn: string) => { c.rpcs.push(fn); return { data: null, error: null }; },
    storage: {
      from: (bucket: string) => ({
        createSignedUrls: async (paths: string[]) => { c.storage.push(`sign:${bucket}:${paths.length}`); return { data: paths.map((x) => ({ path: x, signedUrl: `${SIGNED}&p=${x}` })), error: null }; },
        createSignedUrl: async (x: string) => { c.storage.push(`sign:${bucket}:1`); return { data: { signedUrl: `${SIGNED}&p=${x}` }, error: null }; },
        download: async (x: string) => { c.storage.push(`download:${bucket}:${x}`); return { data: null, error: { message: "no" } }; },
      }),
    },
  } as unknown as Client;
}
const ctx = (user: string | null, metadataRole?: string): Ctx => ({ user, metadataRole, ops: [], rpcs: [], storage: [] });
const KEY = Buffer.alloc(32, 7);
const NOW = 1_800_000_000;
const noStepUp = async (): Promise<string | null> => null;
const stepUp = async (): Promise<string | null> => "verify";
const load = (c: Ctx, id: string, readers?: AutomationReaders) => loadAdminAutomation(makeClient(c), id, c.user ?? "", KEY, NOW, readers);
const tokenOf = (url: string | null) => {
  const m = url ? /[?&]t=([^&]+)/.exec(url) : null;
  return m ? openFileClaim(decodeURIComponent(m[1]), KEY, NOW) : null;
};

async function main() {
  console.log("A. FUNCTIONAL — inspector tests 1–12");
  {
    const c = ctx(ADMIN);
    const r = await load(c, J.ls);
    const run = r.ok && r.automation.kind === "lifestyle" ? r.automation.run : null;
    check("1 a lifestyle GrovShot job: the run its row names (settings.run_id), in the RunView format", !!run && run.id === RUN_LS && r.ok && r.workspaceId === WS_A && r.ownerId === CUST_A,
      r);
    check("2 the real recorded data, unchanged: card, plan, product/scene modules, final prompts byte for byte, statuses, costs, engine/KB version",
      !!run && JSON.stringify(run.card.value) === JSON.stringify(card) && JSON.stringify(run.plan.shots) === JSON.stringify(plan.ujecia)
      && run.prompts.map((x) => x.text).join("|") === [PROMPT_1, PROMPT_2].join("|") && run.prompts[0].references.join() === "1,2"
      && run.status === "ok" && run.orderStatus === "gotowe" && run.apiCostMicros === 1_050_000 && run.input.kbVersion === 5
      && run.input.engineVersion === "grovshot-lifestyle-1.1" && run.calls.some((x) => x.step === "card" && x.model === "claude-opus-5-5"),
      run ? { card: run.card, prompts: run.prompts.length, status: run.orderStatus } : null);
    check("3 shots: both shots with their rounds (QC/stage checks/quality kept), delivered state from the settle step",
      !!run && run.shots.length === 2 && run.shots.every((s) => s.state === "delivered")
      && (run.shots[0].rounds[0].stage_checks as Row)?.plan_kept === true && (run.shots[0].rounds[0].quality as Row)?.quality_status === "unverified"
      && (run.shots[0].rounds[0].boundary_summary as Row)?.requests === 1);
    const json = JSON.stringify(r);
    check("4 the network boundary record (request body, provider answer) never leaves; its summary stays",
      !json.includes("RAW-REQUEST-BODY") && !json.includes("RAW-RESPONSE-BODY") && !json.includes('"boundary"') && json.includes('"boundary_summary"'));
    check("5 no storage path and no signed storage URL anywhere in the answer (photos, images, references_prepared, progress)",
      !json.includes(`${WS_A}/`) && !json.includes(`${WS_B}/`) && !json.includes("/storage/v1/object/sign/") && !json.includes("SIGNED-SECRET")
      && !json.includes("PROVIDER-REQ"), json.slice(0, 400));
    const ph = run?.input.photos ?? [];
    const c0 = tokenOf(ph[0]?.url ?? null), img = tokenOf(run?.shots[0].imageUrl ?? null);
    check("6 pictures go through the V4.05 file route: sealed token for THIS admin + THIS job, thumb variant (not an audited view), right bucket/kind",
      ph.length === 3 && !!c0 && c0.u === ADMIN && c0.j === J.ls && c0.w === WS_A && c0.b === "p" && c0.k === "r" && c0.p === photos[0]
      && !!img && img.b === "g" && img.k === "o" && img.p === p(WS_A, `${J.ls}/1.png`) && run!.shots[0].imageUrl!.endsWith("&v=thumb")
      && ph[0].path === "" && run!.shots[0].path === null);
    check("7 a path outside the job's workspace gets NO token (photo 3, shot 2's image)", ph[2]?.url === null && run?.shots[1].imageUrl === null);
    check("8 read-only: no insert/update/upsert/delete, no RPC (no log, no credit), no storage download (no AI, no driving)",
      !c.ops.some((o) => /^(insert|update|upsert|delete):/.test(o)) && c.rpcs.length === 0 && !c.storage.some((s) => s.startsWith("download")), { ops: c.ops, rpcs: c.rpcs });
    const r2 = await load(ctx(ADMIN), J.ls2);
    check("8b every job of the same order shows that order's run", r2.ok && r2.automation.kind === "lifestyle" && r2.automation.run.id === RUN_LS);
  }
  {
    const r = await load(ctx(ADMIN), J.v2);
    const run = r.ok && r.automation.kind === "v2" ? r.automation.run : null;
    check("9 an early template-pipeline order: the V2 run card's data (stages, shots, costs), no signed test images",
      !!run && run.id === RUN_V2 && run.status === "partial" && run.results.length === 0 && run.shots.length === 1 && run.calls.length === 1
      && !JSON.stringify(r).includes("RAW-REQUEST-BODY") && !JSON.stringify(r).includes(`${WS_A}/`), run ?? r);
  }
  {
    const v1 = await load(ctx(ADMIN), J.v1);
    const foreign = await load(ctx(ADMIN), J.foreign);
    const gone = await load(ctx(ADMIN), J.gone);
    const bad = await load(ctx(ADMIN), J.notUuid);
    check("10 nothing recorded → the empty state (kind none): the earlier GrovShot (prompt session), a run in ANOTHER workspace, a missing run, a malformed run id",
      [v1, foreign, gone, bad].every((x) => x.ok && x.automation.kind === "none") && !JSON.stringify(foreign).includes("B PRIVATE"));
    const unread = await load(ctx(ADMIN), J.ls, { ...AUTOMATION_READERS, lifestyle: async () => null });
    const thrown = await load(ctx(ADMIN), J.ls, { ...AUTOMATION_READERS, lifestyle: async () => { throw new Error("db down"); } });
    check("11 a recorded run that cannot be read is 503 unavailable — never shown as \"no recorded run\"",
      !unread.ok && unread.status === 503 && unread.error === "unavailable" && !thrown.ok && thrown.status === 503);
  }
  {
    const outs = await Promise.all([J.gen, J.genWithRun, J.ret, J.thumb].map((id) => load(ctx(ADMIN), id)));
    const missing = await load(ctx(ADMIN), U(999));
    const malformed = await load(ctx(ADMIN), "1 or 1=1");
    check("12 GrovShot only, by the job's STORED tool: Stwórz zdjęcie (even one carrying a run_id), Packshot, Miniaturka → not_grovshot; unknown / malformed id → not_found",
      outs.every((x) => !x.ok && x.status === 404 && x.error === "not_grovshot") && !missing.ok && missing.error === "not_found" && !malformed.ok && malformed.error === "not_found");
  }
  {
    const ws = WS_A;
    const s = scrubDiagnostics({ a: `${ws}/x.png`, b: "keep", c: { path: "p", paths: ["x"], storage_path: "y", boundary: { r: 1 }, d: [SIGNED, `${ws}/y`, 3] }, e: null }, ws);
    check("12b the scrubber: drops path/paths/storage_path/boundary keys and nulls workspace keys and signed URLs at any depth, keeps the rest",
      JSON.stringify(s) === JSON.stringify({ a: null, b: "keep", c: { d: [null, null, 3] }, e: null }), s);
  }

  console.log("\nB. SECURITY BY ROLE (fake Supabase with PROD's is_admin() OR member rules)");
  {
    const gate = async (c: Ctx, step = noStepUp) => adminGate(makeClient(c), step);
    const guest = await gate(ctx(null));
    const a = await gate(ctx(CUST_A));
    const b = await gate(ctx(CUST_B));
    const owner = await gate(ctx(OWNER));
    const meta = await gate(ctx(META_ADMIN, "admin"));
    const step = await gate(ctx(ADMIN), stepUp);
    const ok = await gate(ctx(ADMIN));
    check("S1 guest → 401", !guest.ok && guest.status === 401);
    check("S2 customer A (the order's own owner) → 403: the section is for global admins only", !a.ok && a.status === 403 && a.error === "forbidden");
    check("S3 customer B → 403", !b.ok && b.status === 403);
    check("S4 a workspace owner who is not an admin → 403", !owner.ok && owner.status === 403);
    check("S5 user_metadata.role = admin is NOT an admin (profiles.role decides) → 403", !meta.ok && meta.status === 403);
    check("S6 an admin under the login step-up → 403 step_up", !step.ok && step.status === 403 && step.error === "step_up");
    check("S7 an admin → allowed", ok.ok && ok.userId === ADMIN);
    // Defence in depth: even if the gate were skipped, a customer's own session sees through RLS only.
    const bOnA = await load(ctx(CUST_B), J.ls);
    const aOnB = await load(ctx(CUST_A), J.bJob);
    check("S8 below the gate, RLS still decides: customer B's session cannot read A's job, customer A cannot read B's (not_found)",
      !bOnA.ok && bOnA.error === "not_found" && !aOnB.ok && aOnB.error === "not_found");
    const r = await load(ctx(ADMIN), J.ls);
    const url = r.ok && r.automation.kind === "lifestyle" ? r.automation.run.input.photos[0].url : null;
    const claim = tokenOf(url);
    const m = url ? /[?&]t=([^&]+)/.exec(url) : null;
    const other = m ? openFileClaim(decodeURIComponent(m[1]), Buffer.alloc(32, 9), NOW) : "x";
    const late = m ? openFileClaim(decodeURIComponent(m[1]), KEY, NOW + 16 * 60) : "x";
    check("S9 a file token is bound to the admin who asked (another admin's session is refused by the file route: claim.u), sealed with the server key, valid 15 min",
      !!claim && claim.u === ADMIN && claim.u !== ADMIN2 && other === null && late === null && claim.e === NOW + 15 * 60);
  }

  console.log("\nC. STATIC — what ships");
  {
    const route = read("app/api/admin/generations/automation/route.ts");
    const lib = read("lib/server/admin-generation-automation.ts");
    const client = read("components/admin/generation-automation.tsx");
    const view = read("components/admin/generation-inspector-view.tsx");
    const types = read("lib/admin-generation-types.ts");
    check("C1 route: the V4.05 gate (admin + step-up) first, nodejs, force-dynamic, private no-store on EVERY answer",
      route.indexOf("adminGate(supabase, enforceLoginSecurity)") > 0 && route.indexOf("adminGate(") < route.indexOf("searchParams")
      && route.includes('runtime = "nodejs"') && route.includes('dynamic = "force-dynamic"') && route.includes("private, no-store")
      && (code(route).match(/NextResponse\.json\(/g) ?? []).length === (code(route).match(/headers: NO_STORE/g) ?? []).length);
    check("C2 route reads only `id` from the request; no write, no RPC, no log, no driver, no AI",
      !/searchParams\.get\("(?!id")/.test(route) && !/\.rpc\(|insert\(|update\(|upsert\(|delete\(|drive|after\(/.test(code(route + lib)));
    check("C3 server-only module, admin session only — no service role anywhere in the feature",
      lib.startsWith('import "server-only"') && ![route, lib, client].some((s) => /service_role|SERVICE_ROLE|createAdminClient|SUPABASE_SECRET|srvStorageGrant/.test(s)));
    check("C4 the client: fetch only inside load(), started by the section toggle (lazy), no-store; the previews load on demand (next/dynamic, ssr:false)",
      /async function load\(\)[\s\S]*fetch\(`\/api\/admin\/generations\/automation\?id=\$\{encodeURIComponent\(jobId\)\}`, \{ cache: "no-store"/.test(client)
      && (client.match(/fetch\(/g) ?? []).length === 1 && /function toggle\(\)[\s\S]*void load\(\)/.test(client) && !/useEffect\(\(\) => \{?\s*(void )?load\(/.test(client)
      && /dynamic\(\(\) => import\("@\/components\/admin\/grovshot-shot-run-view"\)\.then\(\(m\) => m\.RunView\), \{ ssr: false \}\)/.test(client)
      && /dynamic\(\(\) => import\("@\/components\/admin\/grovshot-v2-run-card"\)\.then\(\(m\) => m\.GsV2RunCard\), \{ ssr: false \}\)/.test(client));
    check("C5 the view: the section only when tool === grovshot, AFTER outputs and references, before the prompt section",
      /\{details\.tool === "grovshot" && <AutomationSection jobId=\{details\.id\} \/>\}/.test(view)
      && view.indexOf('aria-labelledby="gi-ref"') < view.indexOf("<AutomationSection") && view.indexOf("<AutomationSection") < view.indexOf("<PromptSection text"));
    check("C6 client imports types only from the server side; nothing persisted; no analytics",
      !/from "@\/lib\/server\//.test(client + view) && client.includes('import type { AdminGenAutomation } from "@/lib/admin-generation-types"')
      && /import\("@\/lib\/server\/grovshot-shot\/admin"\)\.ShotRunView/.test(types)
      && ![client, route, lib].some((s) => /localStorage|sessionStorage|indexedDB|gtag|dataLayer|clarity|fbq|sendMeta|telegram|notify\(/i.test(code(s))));
    check("C7 text only — no HTML injection in the section", !/dangerouslySetInnerHTML|innerHTML/.test(client));
    let changed = "";
    try { changed = execFileSync("git", ["diff", "--name-only", "2cd23ef", "--",
      "lib/server/grovshot-shot/admin.ts", "lib/server/grovshot-v2/admin.ts", "app/api/admin/grovshot-shot", "app/api/admin/generations/details", "app/api/admin/generations/file",
      "lib/server/admin-generation.ts"], { encoding: "utf8" }).trim(); }
    catch (e) { changed = `git: ${String(e)}`; }
    check("C8 the previews' readers, the Testy route and the V4.05 routes/module are unchanged (reused as they are)", changed === "", changed);
    // The two previews were MOVED (not rewritten) into their own files, so the inspector can load them without the
    // admin panels' server actions (the generations page went from 3 to 78 actions and its Vercel build ran out of memory).
    const at = (path: string) => execFileSync("git", ["show", `2cd23ef:${path}`], { encoding: "utf8" });
    const tail = (src: string, from: string) => src.slice(src.indexOf(from)).replace(/\n+$/, "");
    const shotOld = at("components/admin/grovshot-shot-client.tsx"), v2Old = at("components/admin/grovshot-v2-client.tsx");
    const shotNow = read("components/admin/grovshot-shot-client.tsx"), v2Now = read("components/admin/grovshot-v2-client.tsx");
    const runView = read("components/admin/grovshot-shot-run-view.tsx"), runCard = read("components/admin/grovshot-v2-run-card.tsx");
    const shotHelpers = shotOld.slice(shotOld.indexOf("type T = "), shotOld.indexOf("/** Bytes a .md file"));
    const usdOf = shotOld && v2Old.slice(v2Old.indexOf("const usdOf = "), v2Old.indexOf("\n", v2Old.indexOf("const usdOf = ")) + 1);
    check("C8b RunView and GsV2RunCard (+ their helpers) moved byte for byte; the panels lost exactly those blocks and import them back",
      tail(runView, "export function RunView(") === tail(shotOld, "export function RunView(")
      && tail(runCard, "export function GsV2RunCard(") === tail(v2Old, "export function GsV2RunCard(")
      && shotHelpers.split("\n").filter(Boolean).every((l) => runView.includes(`export ${l}`)) && runCard.includes(`export ${usdOf}`)
      && shotNow === shotOld.slice(0, shotOld.indexOf("export function RunView(")).replace(/\n+$/, "\n").replace(shotHelpers, "")
        .replace('from "@/components/ui/input";\n', 'from "@/components/ui/input";\nimport { RunView, pre, usd, type T } from "./grovshot-shot-run-view";\n')
      && v2Now === v2Old.slice(0, v2Old.indexOf("export function GsV2RunCard(")).replace(/\n+$/, "\n").replace(usdOf + "\n", "").replace('import { formatDate } from "@/lib/utils";\n', "")
        .replace('from "@/components/ui/input";\n', 'from "@/components/ui/input";\nimport { GsV2RunCard, usdOf } from "./grovshot-v2-run-card";\n'));
    check("C12 the moved previews import no server action and nothing server-side but types (the generations page stays light)",
      [runView, runCard].every((f) => !/@\/app\/actions/.test(f) && !/^import (?!type )[^\n]*@\/lib\/server\//m.test(f) && !/"use server"/.test(f)));
    const flat = (o: unknown, pre = ""): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => typeof v === "object" && v ? flat(v, `${pre}${k}.`) : [`${pre}${k}`]);
    const keys = (d: unknown) => flat((d as { admin: { genInspector: { automation: unknown } } }).admin.genInspector.automation).sort().join();
    const used = [...new Set([...client.matchAll(/admin\.genInspector\.automation\.([\w.]+?)[`"]/g)].map((m) => m[1]))].filter((k) => !k.endsWith("."));
    const plKeys = flat((pl as { admin: { genInspector: { automation: unknown } } }).admin.genInspector.automation);
    check("C9 i18n: the section's keys exist in PL, EN and DE (same set), every used key and every error code present",
      keys(pl) === keys(en) && keys(pl) === keys(de) && used.every((k) => plKeys.includes(k))
      && ["err.forbidden", "err.not_found", "err.unavailable", "err.failed"].every((k) => plKeys.includes(k)));
    check("C10 the empty state reads exactly „Brak zapisanego przebiegu automatyzacji dla tej generacji.”",
      (pl as { admin: { genInspector: { automation: { empty: string } } } }).admin.genInspector.automation.empty === "Brak zapisanego przebiegu automatyzacji dla tej generacji.");
    check("C11 RunView's and GsV2RunCard's own texts (gss.*, aicc.*) are in the admin i18n scope",
      /"gss",/.test(read("lib/i18n/scopes.ts").slice(read("lib/i18n/scopes.ts").indexOf("const admin = ["))) && /"aicc",/.test(read("lib/i18n/scopes.ts").slice(read("lib/i18n/scopes.ts").indexOf("const admin = ["))));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
void main();
