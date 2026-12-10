/**
 * V4.05 — ADMIN GENERATION INSPECTOR.
 *
 * A. Functional: what the details call returns for each tool (Stwórz zdjęcie,
 *    GrovShot run set, GrovShot session set, Packshot/Retusz, Miniaturka,
 *    catalogue-era and incomplete records) and what the file call serves.
 * B. Security by role, against a fake Supabase that enforces the PROD RLS
 *    rules (is_admin() OR workspace member) on rows AND storage: guest,
 *    customer A, customer B, a workspace owner who is not an admin, a
 *    user_metadata "admin", an admin under step-up, a revoked admin, and the
 *    token attacks (other admin, tampered, expired, foreign key, path swap).
 * C. Static guarantees of the shipped files (routes, client, no analytics,
 *    no storage paths, no URL changes, no service role, no persistence).
 *
 * The database itself is verified separately against PROD with read-only
 * role impersonation (see docs/v4.05-admin-generation-inspector.md).
 *
 * Run: npm run test:adminGenInspector
 */
import { readFileSync } from "node:fs";
import {
  adminGate, adminPrompt, loadAdminGeneration, loadAdminGenerationFile, openFileClaim, privateImageHeaders,
  safeWorkspacePath, sealFileClaim, toolOf, isFileVariant, FILE_TOKEN_TTL_S, type FileClaim,
} from "@/lib/server/admin-generation";
import type { Client } from "@/lib/services/workspace";
import type { AdminGenerationDetails } from "@/lib/admin-generation-types";
import pl from "@/lib/i18n/dictionaries/pl.json";
import en from "@/lib/i18n/dictionaries/en.json";
import de from "@/lib/i18n/dictionaries/de.json";

let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: string) {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail ? `\n      ${detail}` : ""}`);
}
const read = (p: string) => readFileSync(p, "utf8");
/** Source without comments — a comment that SAYS "no localStorage" is not a use of it. */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

// ───────────────────────────── fixtures ─────────────────────────────
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = U(1), ADMIN2 = U(2), CUST_A = U(3), CUST_B = U(4), OWNER = U(5), META_ADMIN = U(6);
const WS_A = U(101), WS_B = U(102), WS_ADM = U(103);
const PROD_A = U(201);
const J = {
  gen: U(301), gsCur: U(302), gs1: U(303), gs3: U(304), gsFail: U(305), gsOtherWs: U(306),
  ret: U(307), thumb: U(308), rt1: U(309), rt2: U(310), legacyIds: U(311), legacyNone: U(312),
  sess1: U(313), sess2: U(314), genNoOrigin: U(315), noGen: U(316), promptsCustom: U(317), bJob: U(318),
  admOwn: U(319), ret4k: U(320),
};
const RUN = "run-7f3a";
const SESSION = U(401), CONCEPT = U(402), PIMG1 = U(501), PIMG2 = U(502);
const p = (ws: string, rest: string) => `${ws}/${rest}`;

type Row = Record<string, unknown>;
const profiles: Row[] = [
  { id: ADMIN, role: "admin" }, { id: ADMIN2, role: "admin" }, { id: CUST_A, role: "user" },
  { id: CUST_B, role: "user" }, { id: OWNER, role: "user" }, { id: META_ADMIN, role: "user" },
];
const members: Record<string, string[]> = { [CUST_A]: [WS_A], [OWNER]: [WS_A], [CUST_B]: [WS_B], [META_ADMIN]: [WS_B], [ADMIN]: [WS_ADM] };
const PROMPT = "Butelka na marmurowym blacie,\n  miękkie światło z lewej.\n\n<script>alert(1)</script> & \"cudzysłów\"";

const jobs: Row[] = [
  { id: J.gen, workspace_id: WS_A, user_id: CUST_A, status: "completed", credits_charged: 7, created_at: "2026-12-01T10:00:00Z",
    tool_mode: "generator", prompt_origin: "custom", prompt_text: `${PROMPT}\nAVOID: blur, text`,
    settings: { negative: "blur, text", reference_paths: [p(WS_A, `${PROD_A}/a.jpg`), p(WS_A, `${PROD_A}/b.png`), p(WS_B, "x/evil.jpg"), "../etc/passwd", p(WS_A, "c d.jpg")],
      provider_request: { secret: "PROVIDER-REQ" }, provider_output: { text: "PROVIDER-OUT" } },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null, error_message: "RAW-ERROR" },
  // GrovShot run (V2/V3): shots 2 (current), 1, 3, 4 failed; a same-run job in ANOTHER workspace
  ...[[J.gsCur, 2], [J.gs1, 1], [J.gs3, 3], [J.gsFail, 4]].map(([id, shot], i) => ({
    id, workspace_id: WS_A, user_id: CUST_A, status: id === J.gsFail ? "failed" : "completed", credits_charged: 5,
    created_at: `2026-12-02T10:0${i}:00Z`, tool_mode: "prompts", prompt_origin: "ecomstudio", prompt_text: "ENGINE PROMPT — PRODUCT LOCK",
    settings: { run_id: RUN, shot, engine: "grovshot_v2", reference_paths: [p(WS_A, `${PROD_A}/s${shot}.jpg`)] },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null })),
  { id: J.gsOtherWs, workspace_id: WS_B, user_id: CUST_B, status: "completed", credits_charged: 5, created_at: "2026-12-02T10:09:00Z",
    tool_mode: "prompts", prompt_origin: "ecomstudio", prompt_text: "x", settings: { run_id: RUN, shot: 5 },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  { id: J.ret, workspace_id: WS_A, user_id: CUST_A, status: "completed", credits_charged: 1, created_at: "2026-12-03T10:00:00Z",
    tool_mode: "retouch", prompt_origin: "ecomstudio", prompt_text: "RETOUCH TEMPLATE", settings: { operation: "image_retouch", reference_paths: [p(WS_A, "retusz/in.jpg")], provider_request: { k: 1 } },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  ...[J.rt1, J.rt2].map((id, i) => ({ id, workspace_id: WS_A, user_id: CUST_A, status: "completed", credits_charged: 1,
    created_at: `2026-12-03T11:0${i}:00Z`, tool_mode: "retouch", prompt_origin: "ecomstudio", prompt_text: "T",
    settings: { operation: "image_retouch", reference_paths: [p(WS_A, `retusz/orig${i}.jpg`)] }, reference_image_ids: null, prompt_id: null, prompt_session_id: null })),
  { id: J.thumb, workspace_id: WS_A, user_id: CUST_A, status: "completed", credits_charged: 3, created_at: "2026-12-04T10:00:00Z",
    tool_mode: "ecommerce_thumbnail", prompt_origin: "ecomstudio", prompt_text: "THUMB ENGINE",
    settings: { operation: "ecommerce_thumbnail", run_id: "t-run", retouch: true, reference_paths: [p(WS_A, "thumb/in1.jpg"), `retouched:${J.rt1}`],
      retouched_paths: [p(WS_A, `${J.rt2}/out.png`)] },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  { id: J.legacyIds, workspace_id: WS_A, user_id: CUST_A, status: "completed", credits_charged: 2, created_at: "2026-08-01T10:00:00Z",
    tool_mode: null, prompt_origin: null, prompt_text: "OLD ENGINE", settings: {}, reference_image_ids: [PIMG2, PIMG1], prompt_id: null, prompt_session_id: null },
  { id: J.legacyNone, workspace_id: WS_A, user_id: CUST_A, status: "failed", credits_charged: 0, created_at: "2026-07-01T10:00:00Z",
    tool_mode: null, prompt_origin: null, prompt_text: null, settings: null, reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  ...[J.sess1, J.sess2].map((id, i) => ({ id, workspace_id: WS_A, user_id: CUST_A, status: "completed", credits_charged: 4,
    created_at: `2026-09-0${i + 1}T10:00:00Z`, tool_mode: "prompts", prompt_origin: "ecomstudio", prompt_text: "SESSION ENGINE", settings: {},
    reference_image_ids: null, prompt_id: i === 0 ? CONCEPT : null, prompt_session_id: SESSION })),
  { id: J.genNoOrigin, workspace_id: WS_A, user_id: CUST_A, status: "failed", credits_charged: 0, created_at: "2026-12-05T10:00:00Z",
    tool_mode: "generator", prompt_origin: null, prompt_text: "SOMETHING", settings: { reference_paths: [] }, reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  { id: J.noGen, workspace_id: WS_A, user_id: CUST_A, status: "failed", credits_charged: 0, created_at: "2026-12-06T10:00:00Z",
    tool_mode: "retouch", prompt_origin: "ecomstudio", prompt_text: "x", settings: { operation: "image_retouch", reference_paths: [p(WS_A, "retusz/gone.jpg")] },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  { id: J.promptsCustom, workspace_id: WS_A, user_id: CUST_A, status: "completed", credits_charged: 5, created_at: "2026-12-07T10:00:00Z",
    tool_mode: "prompts", prompt_origin: "custom", prompt_text: "SHOULD NOT SHOW", settings: {}, reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  { id: J.bJob, workspace_id: WS_B, user_id: CUST_B, status: "completed", credits_charged: 7, created_at: "2026-12-08T10:00:00Z",
    tool_mode: "generator", prompt_origin: "custom", prompt_text: "B PRIVATE PROMPT", settings: { reference_paths: [p(WS_B, "pb/1.jpg")] },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  // the admin's OWN workspace: Stwórz zdjęcie with no reference photos
  { id: J.admOwn, workspace_id: WS_ADM, user_id: ADMIN, status: "completed", credits_charged: 2, created_at: "2026-12-09T10:00:00Z",
    tool_mode: "generator", prompt_origin: "custom", prompt_text: "Kubek na białym tle", settings: { reference_paths: [] },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null },
  // Packshot in 4K (J.ret is the 2K one)
  { id: J.ret4k, workspace_id: WS_A, user_id: CUST_A, status: "completed", credits_charged: 1.25, created_at: "2026-12-03T12:00:00Z",
    tool_mode: "retouch", prompt_origin: "ecomstudio", prompt_text: "RETOUCH TEMPLATE", settings: { operation: "image_retouch", quality: "4K", reference_paths: [p(WS_A, "retusz/in4k.jpg")] },
    reference_image_ids: null, prompt_id: null, prompt_session_id: null },
];
const gens: Row[] = [];
const assets: Row[] = [];
const addOut = (job: string, ws: string, file: string, deriv = true) => {
  const gid = U(600 + gens.length);
  gens.push({ id: gid, job_id: job, workspace_id: ws, created_at: "2026-12-09T00:00:00Z" });
  assets.push({ generation_id: gid, asset_type: "image", storage_path: p(ws, file), width: 2048, height: 1536,
    metadata: deriv ? { thumb: p(ws, file.replace(/\.\w+$/, "_t.webp")), preview: p(ws, file.replace(/\.\w+$/, "_p.webp")), pipeline: { secret: "PIPE" } } : {} });
};
addOut(J.gen, WS_A, `${J.gen}/1.png`);
addOut(J.gsCur, WS_A, `${J.gsCur}/1.png`);
addOut(J.gs1, WS_A, `${J.gs1}/1.png`);
addOut(J.gs3, WS_A, `${J.gs3}/1.png`, false);
addOut(J.gsOtherWs, WS_B, `${J.gsOtherWs}/1.png`);
addOut(J.ret, WS_A, `${J.ret}/1.png`);
addOut(J.rt1, WS_A, `${J.rt1}/out.png`);
addOut(J.rt2, WS_A, `${J.rt2}/out.png`);
addOut(J.thumb, WS_A, `${J.thumb}/1.png`);
addOut(J.legacyIds, WS_A, `${J.legacyIds}/1.png`);
addOut(J.sess1, WS_A, `${J.sess1}/1.png`);
addOut(J.sess2, WS_A, `${J.sess2}/1.png`);
addOut(J.bJob, WS_B, `${J.bJob}/1.png`);
addOut(J.admOwn, WS_ADM, `${J.admOwn}/1.png`);
addOut(J.ret4k, WS_A, `${J.ret4k}/1.png`);
Object.assign(assets[assets.length - 1], { width: 4096, height: 4096 });
const productImages: Row[] = [
  { id: PIMG1, workspace_id: WS_A, storage_path: p(WS_A, `${PROD_A}/cat1.jpg`) },
  { id: PIMG2, workspace_id: WS_A, storage_path: p(WS_A, `${PROD_A}/cat2.jpg`) },
];
const promptSessions: Row[] = [{ id: SESSION, workspace_id: WS_A, reference_paths: [p(WS_A, "sess/r1.jpg"), p(WS_A, "sess/r2.jpg"), p(WS_A, "sess/r3.jpg")] }];
const generatedPrompts: Row[] = [{ id: CONCEPT, workspace_id: WS_A, reference_indices: [3, 1] }];
const products: Row[] = [{ id: PROD_A, name: "Butelka 0,5 l" }];
const workspaces: Row[] = [{ id: WS_A, name: "Sklep A" }, { id: WS_B, name: "Sklep B" }, { id: WS_ADM, name: "Sklep administratora" }];

// Bytes: tiny but sniffable.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...new Array(48).fill(1)]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(2)]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, ...new Array(52).fill(3)]);
const files = new Map<string, Uint8Array>();
for (const a of assets) {
  files.set(`generation-assets:${a.storage_path}`, PNG);
  const m = a.metadata as { thumb?: string; preview?: string };
  if (m.thumb && a.generation_id !== gens.find((g) => g.job_id === J.gen)?.id) files.set(`generation-assets:${m.thumb}`, WEBP);
  if (m.preview) files.set(`generation-assets:${m.preview}`, WEBP);
}
for (const x of [p(WS_A, `${PROD_A}/s1.jpg`), p(WS_A, `${PROD_A}/s2.jpg`), p(WS_A, `${PROD_A}/s3.jpg`), p(WS_A, `${PROD_A}/a.jpg`), p(WS_A, `${PROD_A}/b.png`), p(WS_A, "retusz/in.jpg"), p(WS_A, "retusz/in4k.jpg"), p(WS_A, "thumb/in1.jpg"), p(WS_A, `${PROD_A}/cat1.jpg`), p(WS_A, `${PROD_A}/cat2.jpg`), p(WS_A, "sess/r1.jpg"), p(WS_A, "sess/r3.jpg"), p(WS_B, "pb/1.jpg"), p(WS_B, "x/evil.jpg")]) {
  files.set(`product-images:${x}`, JPG);
}
files.set(`product-images:${p(WS_A, "not-an-image.txt")}`, new TextEncoder().encode("hello, this is not an image at all ......................................"));

// ───────────────────────────── fake Supabase with PROD's RLS ─────────────────────────────
type Ctx = { user: string | null; metadataRole?: string; log: { table: string; filters: string[] }[]; rpcs: { fn: string; args: Row }[]; downloads: string[] };
const isAdmin = (c: Ctx) => !!c.user && profiles.some((r) => r.id === c.user && r.role === "admin");
const isMember = (c: Ctx, ws: unknown) => !!c.user && (members[c.user] ?? []).includes(String(ws));
const canSee = (c: Ctx, ws: unknown) => isAdmin(c) || isMember(c, ws);
const jsonPath = (row: Row, col: string): unknown => {
  const m = /^(\w+)->>?(\w+)$/.exec(col);
  if (!m) return row[col];
  const v = (row[m[1]] as Row | null)?.[m[2]];
  return col.includes("->>") ? (v === undefined || v === null ? null : String(v)) : v;
};
const assetView = (a: Row) => ({ ...a, thumb: (a.metadata as Row)?.thumb ?? null, preview: (a.metadata as Row)?.preview ?? null });
function tableRows(c: Ctx, table: string): Row[] {
  switch (table) {
    case "profiles": return profiles.filter((r) => r.id === c.user || isAdmin(c));
    case "generation_jobs": return jobs.filter((j) => canSee(c, j.workspace_id)).map((j) => ({
      ...j,
      products: products.find((x) => x.id === PROD_A && j.workspace_id === WS_A) ? { name: "Butelka 0,5 l" } : null,
      workspaces: workspaces.find((w) => w.id === j.workspace_id) ?? null,
      shot: (j.settings as Row | null)?.shot ?? null,
      operation: (j.settings as Row | null)?.operation ?? null,
      generations: gens.filter((g) => g.job_id === j.id).map((g) => ({ ...g, generation_assets: assets.filter((a) => a.generation_id === g.id).map(assetView) })),
    }));
    case "generations": return gens.filter((g) => canSee(c, g.workspace_id)).map((g) => ({ ...g, generation_assets: assets.filter((a) => a.generation_id === g.id).map(assetView) }));
    case "product_images": return productImages.filter((r) => canSee(c, r.workspace_id));
    case "prompt_sessions": return promptSessions.filter((r) => canSee(c, r.workspace_id));
    case "generated_prompts": return generatedPrompts.filter((r) => canSee(c, r.workspace_id));
    default: return [];
  }
}
function makeClient(c: Ctx): Client {
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    const desc: string[] = [];
    let limit = Infinity;
    const entry = { table, filters: desc };
    c.log.push(entry);
    const run = () => tableRows(c, table).filter((r) => filters.every((f) => f(r))).slice(0, limit);
    const b = {
      select: () => b,
      eq: (col: string, v: unknown) => { desc.push(`${col}=${String(v)}`); filters.push((r) => jsonPath(r, col) === v); return b; },
      in: (col: string, vs: unknown[]) => { desc.push(`${col} in`); filters.push((r) => vs.includes(jsonPath(r, col))); return b; },
      order: () => b,
      limit: (n: number) => { limit = n; return b; },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (res: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: run(), error: null }).then(res),
    };
    return b;
  };
  return {
    auth: { getUser: async () => ({ data: { user: c.user ? { id: c.user, user_metadata: c.metadataRole ? { role: c.metadataRole } : {} } : null } }) },
    from,
    rpc: async (fn: string, args: Row) => { c.rpcs.push({ fn, args }); return { data: null, error: null }; },
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          c.downloads.push(`${bucket}:${path}`);
          const ws = path.split("/")[0];
          // storage.objects policy (PROD): bucket private; member of folder[1] OR is_admin()
          if (!canSee(c, ws)) return { data: null, error: { message: "not found" } };
          const bytes = files.get(`${bucket}:${path}`);
          return bytes ? { data: new Blob([bytes as BlobPart]), error: null } : { data: null, error: { message: "not found" } };
        },
      }),
    },
  } as unknown as Client;
}
const ctx = (user: string | null, metadataRole?: string): Ctx => ({ user, metadataRole, log: [], rpcs: [], downloads: [] });
const KEY = Buffer.alloc(32, 7);
const KEY2 = Buffer.alloc(32, 9);
const NOW = 1_800_000_000;
const noStepUp = async (): Promise<string | null> => null;
const stepUp = async (): Promise<string | null> => "verify";
const resizeCalls: number[] = [];
const resize = async (_b: Uint8Array, edge: number) => { resizeCalls.push(edge); return WEBP; };
const EDGES = { thumb: 640, preview: 1400 };

async function details(user: string, id: string): Promise<AdminGenerationDetails | null> {
  const r = await loadAdminGeneration(makeClient(ctx(user)), id, user, KEY, NOW);
  return r?.details ?? null;
}
const claimOf = (token: string) => openFileClaim(token, KEY, NOW) as FileClaim;

async function main() {
  console.log("A. FUNCTIONAL — what an admin sees");
  {
    const d = (await details(ADMIN, J.gen))!;
    check("A1 Stwórz zdjęcie: tool generator, workspace/product/status/credits/date from the row",
      d.tool === "generator" && d.workspace === "Sklep A" && d.product === "Butelka 0,5 l" && d.status === "completed" && d.credits === 7 && d.createdAt === "2026-12-01T10:00:00Z");
    check("A2 prompt = the customer's text EXACTLY (line breaks, indentation, symbols) without the app's AVOID line",
      d.prompt?.text === PROMPT, JSON.stringify(d.prompt));
    check("A3 one output with its size; references = only the 2 safe paths of THIS workspace (foreign, '..', spaces dropped)",
      d.outputs.length === 1 && d.outputs[0].width === 2048 && d.references.items.length === 2 && d.references.known
      && d.references.items.every((r) => r.kind === "product") && claimOf(d.references.items[0].token).p === p(WS_A, `${PROD_A}/a.jpg`)
      && claimOf(d.references.items[1].token).p === p(WS_A, `${PROD_A}/b.png`));
    const json = JSON.stringify(d);
    check("A4 no technical data in the payload: provider request/output, settings, engine text, raw error, storage paths",
      !/PROVIDER-REQ|PROVIDER-OUT|provider_|settings|AVOID|RAW-ERROR|PIPE|negative|storage_path/.test(json) && !json.includes(WS_A) && !json.includes(".png") && !json.includes(".jpg"));
    check("A5 output tokens reference the original + the stored derivatives",
      claimOf(d.outputs[0].token).p === p(WS_A, `${J.gen}/1.png`) && claimOf(d.outputs[0].token).t === p(WS_A, `${J.gen}/1_t.webp`)
      && claimOf(d.outputs[0].token).pv === p(WS_A, `${J.gen}/1_p.webp`) && claimOf(d.outputs[0].token).k === "o");
  }
  {
    const d = (await details(ADMIN, J.gsCur))!;
    check("A6 GrovShot run: every output of the SAME run_id in the SAME workspace (3 of 4 jobs; the other workspace's job excluded)",
      d.tool === "grovshot" && d.outputs.length === 3 && d.set?.kind === "run" && d.set.jobs === 4 && d.set.withoutResult === 1,
      JSON.stringify(d.set));
    check("A7 ordered by shot (1,2,3) with the inspected one marked current",
      d.outputs.map((o) => o.shot).join(",") === "1,2,3" && d.outputs.filter((o) => o.current).length === 1 && d.outputs[1].current);
    check("A8 GrovShot: no prompt section (engine prompts never shown) and references are the inspected shot's own",
      d.prompt === null && !JSON.stringify(d).includes("ENGINE") && d.references.items.length === 1 && claimOf(d.references.items[0].token).p === p(WS_A, `${PROD_A}/s2.jpg`));
    const d3 = (await details(ADMIN, J.gs3))!;
    check("A9 an output without a stored thumb still gets a token (thumb built in memory later)",
      d3.outputs.find((o) => o.current) !== undefined && claimOf(d3.outputs.find((o) => o.current)!.token).t === undefined);
  }
  {
    const d = (await details(ADMIN, J.sess1))!;
    check("A10 older GrovShot: the set is the same prompt session; refs recovered from the session by the concept's recorded indices (3, 1)",
      d.set?.kind === "session" && d.set.jobs === 2 && d.outputs.length === 2 && d.references.known
      && d.references.items.map((r) => claimOf(r.token).p).join("|") === [p(WS_A, "sess/r3.jpg"), p(WS_A, "sess/r1.jpg")].join("|"));
  }
  {
    const d = (await details(ADMIN, J.ret))!;
    check("A11 Packshot/Retusz: tool retouch, the original photo as reference, NO prompt section",
      d.tool === "retouch" && d.prompt === null && d.references.items.length === 1 && claimOf(d.references.items[0].token).p === p(WS_A, "retusz/in.jpg")
      && !JSON.stringify(d).includes("RETOUCH TEMPLATE"));
    const k4 = (await details(ADMIN, J.ret4k))!;
    const c4 = ctx(ADMIN);
    const full4 = await loadAdminGenerationFile(makeClient(c4), k4.outputs[0].token, "full", ADMIN, KEY, NOW, resize, EDGES);
    check("A11b Packshot 2K vs 4K: each output carries its own stored size (2048 / 4096) and „full” is the untouched 4K original",
      d.outputs[0].width === 2048 && k4.tool === "retouch" && k4.prompt === null && k4.credits === 1.25
      && k4.outputs.length === 1 && k4.outputs[0].width === 4096 && k4.outputs[0].height === 4096
      && full4.ok && full4.body instanceof Blob && c4.downloads.at(-1) === `generation-assets:${p(WS_A, `${J.ret4k}/1.png`)}`);
    const t = (await details(ADMIN, J.thumb))!;
    check("A12 Miniaturka: input photo + the carried retouched photo (product) + this run's Packshot AI result (retouched), no prompt",
      t.tool === "thumbnail" && t.prompt === null
      && t.references.items.map((r) => `${r.kind}:${claimOf(r.token).b}:${claimOf(r.token).p}`).join("|")
        === [`product:p:${p(WS_A, "thumb/in1.jpg")}`, `product:g:${p(WS_A, `${J.rt1}/out.png`)}`, `retouched:g:${p(WS_A, `${J.rt2}/out.png`)}`].join("|"));
  }
  {
    const d = (await details(ADMIN, J.legacyIds))!;
    check("A13 catalogue-era row: references from reference_image_ids in their recorded order",
      d.tool === "other" && d.references.items.map((r) => claimOf(r.token).p).join("|") === [p(WS_A, `${PROD_A}/cat2.jpg`), p(WS_A, `${PROD_A}/cat1.jpg`)].join("|") && d.references.known);
    const n = (await details(ADMIN, J.legacyNone))!;
    check("A14 a record with nothing recorded: no outputs, references unknown (not 'none'), settings null handled",
      n.outputs.length === 0 && n.references.items.length === 0 && n.references.known === false && n.prompt === null);
    const g = (await details(ADMIN, J.genNoOrigin))!;
    check("A15 Stwórz zdjęcie without a recorded customer origin: section shown, text null (\"not saved\"), engine text never used",
      g.prompt !== null && g.prompt.text === null && g.references.known === true && g.references.items.length === 0);
    const own = (await details(ADMIN, J.admOwn))!;
    check("A15b the admin's OWN generation (Stwórz zdjęcie, no reference photos): prompt shown, references known and empty (\"Brak zapisanych…\")",
      own.workspace === "Sklep administratora" && own.tool === "generator" && own.prompt?.text === "Kubek na białym tle"
      && own.references.known && own.references.items.length === 0 && own.outputs.length === 1);
    const x = (await details(ADMIN, J.noGen))!;
    check("A16 failed job without a generation: outputs empty, its recorded reference still listed", x.outputs.length === 0 && x.references.items.length === 1);
    const pc = (await details(ADMIN, J.promptsCustom))!;
    check("A17 a non-„Stwórz zdjęcie” tool never shows a prompt even if a row claims origin 'custom'", pc.prompt === null && !JSON.stringify(pc).includes("SHOULD NOT SHOW"));
    check("A18 unknown or malformed id → null", (await details(ADMIN, U(999))) === null && (await details(ADMIN, "1 or 1=1")) === null);
    check("A19 toolOf / adminPrompt rules", toolOf({ tool_mode: null, prompt_origin: "custom", settings: null }) === "generator"
      && toolOf({ tool_mode: null, prompt_origin: null, settings: { operation: "image_retouch" } }) === "retouch"
      && toolOf({ tool_mode: "x-unknown", prompt_origin: null, settings: null }) === "other"
      && adminPrompt({ tool_mode: "retouch", prompt_origin: "custom", prompt_text: "x", settings: null }) === null);
  }

  console.log("\nA'. FILES");
  {
    const c = ctx(ADMIN);
    const d = (await loadAdminGeneration(makeClient(c), J.gsCur, ADMIN, KEY, NOW))!.details;
    const out = d.outputs.find((o) => o.current)!;
    const thumb = await loadAdminGenerationFile(makeClient(c), out.token, "thumb", ADMIN, KEY, NOW, resize, EDGES);
    check("A20 thumb: the stored derivative, not the original", thumb.ok && thumb.mime === "image/webp" && !thumb.derived && c.downloads.at(-1) === `generation-assets:${p(WS_A, `${J.gsCur}/1_t.webp`)}`);
    const full = await loadAdminGenerationFile(makeClient(c), out.token, "full", ADMIN, KEY, NOW, resize, EDGES);
    check("A21 full: the untouched original (PNG, same bytes, streamed as a Blob)",
      full.ok && full.mime === "image/png" && full.body instanceof Blob && full.length === PNG.length && c.downloads.at(-1) === `generation-assets:${p(WS_A, `${J.gsCur}/1.png`)}`);
    const ref = d.references.items[0];
    resizeCalls.length = 0;
    const rt = await loadAdminGenerationFile(makeClient(c), ref.token, "thumb", ADMIN, KEY, NOW, resize, EDGES);
    check("A22 product photo (no derivative): a small copy made in memory at the grid edge", rt.ok && rt.derived && rt.mime === "image/webp" && resizeCalls.join() === "640");
    const g = (await loadAdminGeneration(makeClient(c), J.gen, ADMIN, KEY, NOW))!.details;
    resizeCalls.length = 0;
    const fb = await loadAdminGenerationFile(makeClient(c), g.outputs[0].token, "thumb", ADMIN, KEY, NOW, resize, EDGES);
    check("A23 a stored derivative that is gone: built from the original instead", fb.ok && fb.derived && resizeCalls.join() === "640");
    const pvw = await loadAdminGenerationFile(makeClient(c), g.outputs[0].token, "preview", ADMIN, KEY, NOW, resize, EDGES);
    check("A24 preview: the stored lightbox derivative", pvw.ok && !pvw.derived && pvw.mime === "image/webp");
    const x = (await loadAdminGeneration(makeClient(c), J.noGen, ADMIN, KEY, NOW))!.details;
    const gone = await loadAdminGenerationFile(makeClient(c), x.references.items[0].token, "full", ADMIN, KEY, NOW, resize, EDGES);
    check("A25 a file deleted from storage → 404 file_missing (shown as „Plik nie jest już dostępny.”)", !gone.ok && gone.status === 404 && gone.error === "file_missing");
    const bad = sealFileClaim({ v: 1, u: ADMIN, j: J.gen, w: WS_A, b: "p", p: p(WS_A, "not-an-image.txt"), k: "r", e: NOW + 60 }, KEY);
    const txt = await loadAdminGenerationFile(makeClient(c), bad, "full", ADMIN, KEY, NOW, resize, EDGES);
    check("A26 bytes that are not an image are refused (415), whatever the name", !txt.ok && txt.status === 415);
    const h = privateImageHeaders("image/png", null, "grovbase-output.png");
    check("A27 headers: private no-store, nosniff, sandbox CSP, same-origin CORP, no-referrer, inline; no Content-Length when streamed",
      h["Cache-Control"].startsWith("private, no-store") && h["X-Content-Type-Options"] === "nosniff" && h["Content-Security-Policy"].includes("sandbox")
      && h["Cross-Origin-Resource-Policy"] === "same-origin" && h["Referrer-Policy"] === "no-referrer" && h["Content-Disposition"].startsWith("inline") && !("Content-Length" in h));
    check("A28 variants: thumb | preview | full only", isFileVariant("thumb") && isFileVariant("full") && isFileVariant("preview") && !isFileVariant("original") && !isFileVariant(null));
  }

  console.log("\nB. SECURITY — roles, tokens, swaps");
  {
    const gate = async (c: Ctx, login: () => Promise<string | null> = noStepUp) => adminGate(makeClient(c), login);
    const anon = await gate(ctx(null));
    check("B1 guest → 401", !anon.ok && anon.status === 401);
    const a = ctx(CUST_A);
    const ga = await gate(a);
    check("B2 customer A → 403, and no generation table was even queried", !ga.ok && ga.status === 403 && !a.log.some((l) => l.table !== "profiles"));
    check("B3 customer B → 403", !(await gate(ctx(CUST_B))).ok);
    check("B4 workspace OWNER who is not an admin → 403", (await gate(ctx(OWNER))).ok === false);
    const meta = await gate(ctx(META_ADMIN, "admin"));
    check("B5 user_metadata.role = 'admin' grants nothing (profiles.role is 'user') → 403", !meta.ok && meta.status === 403);
    const su = await gate(ctx(ADMIN), stepUp);
    check("B6 admin on an unconfirmed new device (step-up) → 403 step_up", !su.ok && su.error === "step_up");
    const ok = await gate(ctx(ADMIN));
    check("B7 global admin → allowed", ok.ok && ok.userId === ADMIN);

    // Even if a gate were bypassed, RLS still hides another workspace from a customer.
    const leak = await loadAdminGeneration(makeClient(ctx(CUST_A)), J.bJob, CUST_A, KEY, NOW);
    check("B8 (defence in depth) customer A asking for B's job id: RLS returns nothing → null", leak === null);
    const own = (await details(ADMIN, J.bJob))!;
    check("B9 admin sees B's job; its tokens are pinned to B's workspace", own.workspace === "Sklep B" && claimOf(own.outputs[0].token).w === WS_B);

    const d = (await details(ADMIN, J.gen))!;
    const tok = d.outputs[0].token;
    const other = await loadAdminGenerationFile(makeClient(ctx(ADMIN2)), tok, "full", ADMIN2, KEY, NOW, resize, EDGES);
    check("B10 a token issued to admin X is refused for admin Y", !other.ok && other.status === 403);
    const raw = Buffer.from(tok, "base64url");
    raw[20] ^= 1;
    check("B11 one flipped bit → refused (authenticated encryption)", openFileClaim(raw.toString("base64url"), KEY, NOW) === null);
    check("B12 expired (15 min) → refused", openFileClaim(tok, KEY, NOW + FILE_TOKEN_TTL_S + 1) === null && openFileClaim(tok, KEY, NOW + FILE_TOKEN_TTL_S - 1) !== null);
    check("B13 sealed with another key → refused", openFileClaim(tok, KEY2, NOW) === null);
    check("B14 garbage / huge / non-base64url → refused", openFileClaim("../../etc/passwd", KEY, NOW) === null && openFileClaim("A".repeat(5000), KEY, NOW) === null && openFileClaim(null, KEY, NOW) === null);
    const clear = Buffer.from(tok, "base64url").toString("latin1");
    check("B15 tokens are opaque: no path, workspace or job id readable in them", !clear.includes(WS_A) && !clear.includes(".png") && !clear.includes(J.gen));
    // Path swap: a validly-sealed claim pointing outside its own workspace (or traversing) is rejected on open.
    const swap = (over: Partial<FileClaim>) => sealFileClaim({ v: 1, u: ADMIN, j: J.gen, w: WS_A, b: "p", p: p(WS_A, "x.jpg"), k: "r", e: NOW + 60, ...over }, KEY);
    check("B16 storage path swap → refused: other workspace's path, '..', odd characters, unknown bucket",
      openFileClaim(swap({ p: p(WS_B, "pb/1.jpg") }), KEY, NOW) === null && openFileClaim(swap({ p: `${WS_A}/../${WS_B}/pb/1.jpg` }), KEY, NOW) === null
      && openFileClaim(swap({ p: `${WS_A}/a?b.jpg` }), KEY, NOW) === null && openFileClaim(swap({ b: "knowledge" as never }), KEY, NOW) === null
      && openFileClaim(swap({ t: p(WS_B, "t.webp") }), KEY, NOW) === null);
    // workspace_id swap: claim says WS_B for a job that is in WS_A → the DB re-read refuses it.
    const wsSwap = sealFileClaim({ v: 1, u: ADMIN, j: J.gen, w: WS_B, b: "p", p: p(WS_B, "pb/1.jpg"), k: "r", e: NOW + 60 }, KEY);
    const ws = await loadAdminGenerationFile(makeClient(ctx(ADMIN)), wsSwap, "full", ADMIN, KEY, NOW, resize, EDGES);
    check("B17 workspace_id swap (job in A, token says B) → 404 from the database re-read, no download", !ws.ok && ws.status === 404);
    const c = ctx(CUST_B);
    const asCust = await loadAdminGenerationFile(makeClient(c), tok, "full", CUST_B, KEY, NOW, resize, EDGES);
    check("B18 an admin's token replayed by customer B (gate bypassed) → refused, nothing downloaded", !asCust.ok && c.downloads.length === 0);
    // Role revoked after the token was issued: the next request's gate refuses it.
    profiles[1].role = "user";
    const revoked = await adminGate(makeClient(ctx(ADMIN2)), noStepUp);
    profiles[1].role = "admin";
    check("B19 role revoked → the very next file/detail request is 403 (tokens never stand in for the role)", !revoked.ok && revoked.status === 403);
    // Direct storage request as a customer of another workspace (storage policy).
    const direct = await makeClient(ctx(CUST_A)).storage.from("product-images").download(p(WS_B, "pb/1.jpg"));
    check("B20 direct Storage read of B's photo as customer A → refused by the storage policy", direct.data === null);
    check("B21 safeWorkspacePath", safeWorkspacePath(p(WS_A, "a/b_c-1.png"), WS_A) && !safeWorkspacePath(p(WS_B, "a.png"), WS_A) && !safeWorkspacePath(`${WS_A}/../x`, WS_A) && !safeWorkspacePath(`${WS_A}`, WS_A));
  }

  console.log("\nC. STATIC — what ships");
  {
    const detailsRoute = read("app/api/admin/generations/details/route.ts");
    const fileRoute = read("app/api/admin/generations/file/route.ts");
    const lib = read("lib/server/admin-generation.ts");
    const root = read("components/admin/generation-inspector.tsx");
    const view = read("components/admin/generation-inspector-view.tsx");
    const ui = `${root}\n${view}`;
    const lb = read("components/admin/generation-lightbox.tsx");
    const page = read("app/admin/generations/page.tsx");
    const all = [detailsRoute, fileRoute, lib, ui, lb];
    check("C1 both routes: gate with the admin step-up check first, nodejs, force-dynamic, no-store on every answer",
      [detailsRoute, fileRoute].every((r) => r.includes("adminGate(supabase, enforceLoginSecurity)") && r.includes('runtime = "nodejs"') && r.includes('dynamic = "force-dynamic"') && r.includes("private, no-store")));
    check("C2 the file route accepts only `t` and `v` — no path, bucket, workspace or user from the client",
      !/searchParams\.get\("(path|p|bucket|b|workspace|w|user|u|id)"\)|params\.get\("(path|p|bucket|b|workspace|w|user|u|id)"\)/.test(fileRoute));
    check("C3 the module is server-only; no service-role key anywhere in the feature",
      lib.startsWith('import "server-only"') && !all.some((s) => /service_role|SERVICE_ROLE|createAdminClient|SUPABASE_SECRET/.test(s)));
    check("C4 the client imports types only from the feature's server side",
      !/from "@\/lib\/server\//.test(ui) && !/from "@\/lib\/server\//.test(lb) && ui.includes('from "@/lib/admin-generation-types"'));
    check("C4b the dialog, its sections and the lightbox are loaded on demand (next/dynamic, no SSR) — the list ships none of it",
      /dynamic\(\(\) => import\("\.\/generation-inspector-view"\)/.test(root) && root.includes("ssr: false")
      && !/generation-lightbox|zoom-pan|lucide-react/.test(root) && view.includes('from "./generation-lightbox"'));
    check("C5 nothing persisted in the browser: no localStorage / sessionStorage / indexedDB / caches",
      ![ui, lb].some((s) => /localStorage|sessionStorage|indexedDB|caches\./.test(code(s))));
    check("C6 the URL never changes: history entries carry state only (pushState/replaceState with \"\" and no URL)",
      (ui.match(/history\.(pushState|replaceState)\(/g) ?? []).length >= 4
      && (ui.match(/history\.(pushState|replaceState)\([^;]*?, ""\)/g) ?? []).length === (ui.match(/history\.(pushState|replaceState)\(/g) ?? []).length
      && !/router\.(push|replace)\(|searchParams/.test(ui));
    check("C7 no analytics, marketing or messaging call in the feature (GA4, Clarity, Meta, Telegram, notify)",
      !all.some((s) => /gtag|dataLayer|clarity|fbq|meta-pixel|sendMeta|telegram|notify\(|trackEvent|sendGa/i.test(s)));
    check("C8 images are plain <img> against the admin route (no next/image optimizer, no storage URL)",
      !/next\/image|createSignedUrl|getPublicUrl/.test(ui + lb + lib) && ui.includes("/api/admin/generations/file?v="));
    check("C9 the prompt is rendered as text (<pre>{text}</pre>), never as HTML",
      !/dangerouslySetInnerHTML|innerHTML/.test(ui + lb) && /<pre[^>]*>\s*\{text\}\s*<\/pre>/.test(ui));
    check("C10 audit: details open + full/preview views logged with metadata only (surface/tool/file/variant), thumbnails not",
      detailsRoute.includes('"admin.generation_viewed"') && fileRoute.includes('"admin.generation_file_viewed"') && fileRoute.includes('if (variant !== "thumb")')
      && /p_metadata: \{ surface: "admin_inspector", tool: loaded\.details\.tool \}/.test(detailsRoute)
      && /p_metadata: \{ surface: "admin_inspector", file: [^}]*variant \}/.test(fileRoute));
    check("C11 the list query is unchanged (no prompt, settings or paths selected for 50 rows)",
      page.includes('.select("id, status, credits_charged, created_at, products(name), workspaces(name)",') && !/settings|prompt_text|storage_path/.test(page));
    check("C12 the list keeps its filters and pager; the row title is a keyboard-reachable button",
      page.includes("href(s)") && page.includes("pageHref(page + 1)") && page.includes("<GenerationOpenButton") && ui.includes('type="button" data-gen-open'));
    check("C13 the lightbox claims touch gestures on its stage only (page zoom untouched) and keeps the picture whole",
      lb.includes("touch-none") && !/maximum-scale|user-scalable|viewport/.test(lb + ui) && read("components/genv3/zoom-pan.tsx").includes("object-contain"));
    check("C14 the provider payload never leaves the module (settings read server-side, never put in the details object)",
      !/settings[,:]?\s*(job\.)?settings/.test(lib.slice(lib.indexOf("const details: AdminGenerationDetails"), lib.indexOf("return { details"))));
    check("C15 i18n: every genInspector key exists in PL, EN and DE",
      (() => {
        const flat = (o: unknown, pre = ""): string[] => Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => typeof v === "object" ? flat(v, `${pre}${k}.`) : [`${pre}${k}`]);
        const ks = (d: unknown) => flat((d as { admin: { genInspector: unknown } }).admin.genInspector).sort().join();
        const used = [...new Set([...(ui + lb).matchAll(/admin\.genInspector\.([\w.]+?)[`"]/g)].map((m) => m[1]))].filter((k) => !k.endsWith("."));
        const plKeys = flat((pl as { admin: { genInspector: unknown } }).admin.genInspector);
        const dyn = ["tool.generator", "tool.grovshot", "tool.retouch", "tool.thumbnail", "tool.other", "ref.product", "ref.inspiration", "ref.marked", "ref.retouched",
          "err.not_found", "err.forbidden", "err.unavailable", "err.failed"];
        return ks(pl) === ks(en) && ks(pl) === ks(de) && used.every((k) => plKeys.includes(k)) && dyn.every((k) => plKeys.includes(k));
      })());
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
void main();
