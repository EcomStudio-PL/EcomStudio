import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { enforceLoginSecurity } from "@/lib/server/login-security";
import {
  adminGate, fileTokenKey, isFileVariant, loadAdminGenerationFile, privateImageHeaders,
} from "@/lib/server/admin-generation";
import { PREVIEW_EDGE, PREVIEW_QUALITY, THUMB_EDGE, THUMB_QUALITY } from "@/lib/thumbs";

// sharp is a native module; it cannot run on the edge runtime.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

/**
 * ADMIN-ONLY: one picture of an inspected generation (V4.05).
 *
 * `t` is the sealed token the details call issued (no storage path ever comes
 * from the browser); `v` is thumb | preview | full. Every request re-checks the
 * admin role and the step-up state, opens the token (this admin, not expired),
 * re-reads the job and downloads with the ADMIN'S session, so the storage
 * policies decide as well. The original is streamed untouched; a missing grid
 * or preview derivative is made in memory and never stored. Full views are
 * recorded in the activity log (metadata only).
 */
export async function GET(request: Request) {
  const supabase = await createClient();
  const gate = await adminGate(supabase, enforceLoginSecurity);
  if (!gate.ok) return NextResponse.json({ ok: false, error: gate.error }, { status: gate.status, headers: NO_STORE });

  const params = new URL(request.url).searchParams;
  const variant = params.get("v") ?? "thumb";
  if (!isFileVariant(variant)) return NextResponse.json({ ok: false, error: "invalid" }, { status: 400, headers: NO_STORE });
  const key = fileTokenKey();
  if (!key) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503, headers: NO_STORE });

  const result = await loadAdminGenerationFile(
    supabase, params.get("t"), variant, gate.userId, key, Math.floor(Date.now() / 1000),
    async (bytes, edge) => {
      const { default: sharp } = await import("sharp");
      const quality = edge === THUMB_EDGE ? THUMB_QUALITY : PREVIEW_QUALITY;
      const out = await sharp(Buffer.from(bytes), { failOn: "none" })
        .rotate()
        .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
        .webp({ quality })
        .toBuffer();
      return new Uint8Array(out);
    },
    { thumb: THUMB_EDGE, preview: PREVIEW_EDGE },
  );
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status, headers: NO_STORE });

  if (variant !== "thumb") {
    await supabase.rpc("log_activity", {
      p_workspace_id: result.claim.w,
      p_action: "admin.generation_file_viewed",
      p_entity_type: "generation_job",
      p_entity_id: result.claim.j,
      p_metadata: { surface: "admin_inspector", file: result.claim.k === "o" ? "output" : "reference", variant },
      ...(result.ownerId ? { p_on_behalf_of: result.ownerId } : {}),
    });
  }

  const ext = result.mime.split("/")[1] ?? "img";
  const name = `grovbase-${result.claim.k === "o" ? "output" : "reference"}.${ext}`;
  // The original goes out as a stream (no Content-Length): a full-size render
  // can be larger than a buffered function response may be.
  const streamed = result.body instanceof Blob;
  const body = result.body instanceof Blob ? result.body.stream() : Buffer.from(result.body);
  return new NextResponse(body, {
    headers: privateImageHeaders(result.mime, streamed ? null : result.length, name),
  });
}
