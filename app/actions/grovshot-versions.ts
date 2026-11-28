"use server";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/database.types";
import { readKb } from "@/lib/grovshot-shot/kb";
import { parseShotSettings } from "@/lib/grovshot-shot/settings";
import { ENGINE_IMPLEMENTATIONS, isEngineImpl, parseRelease, releaseRunnable } from "@/lib/grovshot-shot/engine-versions";

/**
 * GROVSHOT → Wersje silnika — the admin's writes (0187). The role is checked
 * here (profiles.role) AND in every database function. A new release is a
 * snapshot of the LIVE settings + the ACTIVE knowledge version, bound to one
 * implementation of this deployment; it starts as the Testowa version (admins'
 * own orders) — production moves ONLY on `publish`, confirmed by typing the
 * version number. Rollback = publishing an earlier version again.
 */

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const PAGE = "/admin/ai/prompts";

async function adminClient() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  return profile?.role === "admin" ? { supabase, userId: user.id } : null;
}

export async function createEngineVersionAction(input: { name: string; description: string; engineImpl: string }): Promise<Result<{ id: string; number: number }>> {
  const a = await adminClient();
  if (!a) return { ok: false, error: "forbidden" };
  const name = String(input?.name ?? "").trim();
  const description = String(input?.description ?? "").trim();
  if (name.length < 1 || name.length > 80 || description.length > 4000) return { ok: false, error: "invalid_input" };
  if (!isEngineImpl(input?.engineImpl)) return { ok: false, error: "implementation_missing" };
  const impl = ENGINE_IMPLEMENTATIONS[input.engineImpl];
  // What would be snapshotted must be something the engine can run on.
  const [{ data: live }, { data: kb }] = await Promise.all([
    a.supabase.from("app_settings").select("value").eq("key", "grovshot_shot").maybeSingle(),
    a.supabase.from("knowledge_versions").select("parsed").eq("tool_key", "grovshot_shot").eq("active", true).maybeSingle(),
  ]);
  if (!parseShotSettings(live?.value ?? null).ok) return { ok: false, error: "config_invalid" };
  if (!kb || !readKb(kb.parsed)) return { ok: false, error: "knowledge_unpublished" };
  const { data, error } = await a.supabase.rpc("grovshot_engine_version_create", {
    p_req: { name, description, engine_impl: input.engineImpl, image_model: impl.imageModel, compat: [...impl.replays] } as unknown as Json,
  });
  if (error) return { ok: false, error: "generic" };
  const r = data as { id?: string; number?: number; error?: string } | null;
  if (!r || r.error || !r.id) return { ok: false, error: r?.error ?? "generic" };
  revalidatePath(PAGE);
  return { ok: true, id: r.id, number: Number(r.number) };
}

export async function setEngineVersionAction(input: { id: string; action: "test" | "publish" | "archive"; confirm?: number | null; note?: string }): Promise<Result<{ number: number; action: string }>> {
  const a = await adminClient();
  if (!a) return { ok: false, error: "forbidden" };
  if (!["test", "publish", "archive"].includes(input?.action)) return { ok: false, error: "invalid_input" };
  if (input.action !== "archive") {
    // A release this deployment cannot run is never handed to an order.
    const { data: row } = await a.supabase.rpc("grovshot_engine_version_get", { p_token: "", p_id: String(input.id ?? "") });
    const release = parseRelease(row);
    if (!release) return { ok: false, error: "not_found" };
    if (!releaseRunnable(release).ok) return { ok: false, error: "implementation_missing" };
  }
  const { data, error } = await a.supabase.rpc("grovshot_engine_version_set", {
    p_version_id: String(input.id ?? ""), p_action: input.action,
    p_confirm: Number.isInteger(input.confirm) ? Number(input.confirm) : null, p_note: String(input.note ?? "").slice(0, 2000) || null,
  });
  if (error) return { ok: false, error: "generic" };
  const r = data as { number?: number; action?: string; unchanged?: boolean; error?: string } | null;
  if (!r || r.error) return { ok: false, error: r?.error ?? "generic" };
  revalidatePath(PAGE);
  return { ok: true, number: Number(r.number), action: r.unchanged ? "unchanged" : String(r.action) };
}
