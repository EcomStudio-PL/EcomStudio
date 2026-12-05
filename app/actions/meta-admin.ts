"use server";
import { revalidatePath, revalidateTag } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/services/audit";
import type { Json } from "@/lib/database.types";
import { clearSecret, putSecret, readSecret, secretStatuses } from "@/lib/server/secret-store";
import { META_TOKEN_SECRET, metaEnvAllowed, testMetaConnection } from "@/lib/server/meta/capi";
import { META_TOGGLES, type MetaToggle } from "@/lib/marketing/meta-events";

/**
 * ADMIN — Integracje marketingowe → Meta Ads (05.12.2026, 0194).
 *
 * The configuration row is written only here and only by an admin (re-checked
 * on every call: a server action is its own entry point; RLS enforces it again
 * in the database). The Conversions API token goes into Vault through the
 * secret store and NEVER comes back: the panel gets "configured", its last
 * four characters (cut in the database) and the date. A blank token field
 * means "keep". Every save is audited without the token. A change reaches
 * visitors within a minute (the public config cache) — no redeploy.
 *
 * Error codes: forbidden · invalid_pixel · invalid_test_code · pixel_required ·
 * token_required · token_failed · not_configured · generic.
 */

const PAGE = "/admin/marketing";

async function requireAdmin() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (profile?.role !== "admin") return null;
  return { supabase, adminId: user.id };
}

export type MetaEventRow = {
  id: string; event_name: string; channel: string; status: string; test: boolean;
  attempts: number; last_error: string | null; event_time: string; sent_at: string | null;
};

export type MetaPanel = {
  enabled: boolean;
  pixelId: string;
  testMode: boolean;
  testEventCode: string;
  events: Record<MetaToggle, boolean>;
  token: { configured: boolean; lastFour: string | null; updatedAt: string | null };
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  lastTest: { at: string; ok: boolean; message: string | null } | null;
  production: boolean;
  recent: MetaEventRow[];
  counts: Record<string, number>;
};

function toggles(raw: unknown): Record<MetaToggle, boolean> {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(META_TOGGLES.map((k) => [k, src[k] !== false])) as Record<MetaToggle, boolean>;
}

export async function metaPanelAction(): Promise<MetaPanel | null> {
  const admin = await requireAdmin();
  if (!admin) return null;
  const { supabase } = admin;
  const [{ data: c, error }, statuses, { data: recent }] = await Promise.all([
    supabase.from("meta_config").select("*").eq("id", true).maybeSingle(),
    secretStatuses(supabase, [META_TOKEN_SECRET]),
    supabase.from("meta_event_outbox")
      .select("id, event_name, channel, status, test, attempts, last_error, event_time, sent_at")
      .order("created_at", { ascending: false }).limit(100),
  ]);
  if (error || !c) return null;
  const rows = (recent ?? []) as MetaEventRow[];
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const token = statuses.get(META_TOKEN_SECRET) ?? { configured: false, lastFour: null, updatedAt: null };
  return {
    enabled: c.enabled, pixelId: c.pixel_id, testMode: c.test_mode, testEventCode: c.test_event_code,
    events: toggles(c.events), token,
    lastSuccessAt: c.last_success_at, lastErrorAt: c.last_error_at, lastError: c.last_error,
    lastTest: c.last_test_at ? { at: c.last_test_at, ok: c.last_test_ok === true, message: c.last_test_message } : null,
    production: metaEnvAllowed(), recent: rows, counts,
  };
}

export type MetaSaveInput = {
  enabled: boolean;
  pixelId: string;
  /** Blank = keep the stored token. */
  token?: string;
  testMode: boolean;
  testEventCode: string;
  events: Partial<Record<MetaToggle, boolean>>;
};

type Result = { ok: true } | { ok: false; error: string };

export async function saveMetaConfigAction(input: MetaSaveInput): Promise<Result> {
  const admin = await requireAdmin();
  if (!admin) return { ok: false, error: "forbidden" };
  const { supabase, adminId } = admin;
  const pixelId = String(input?.pixelId ?? "").trim();
  const testCode = String(input?.testEventCode ?? "").trim();
  const token = typeof input?.token === "string" ? input.token.trim() : "";
  if (pixelId && !/^[0-9]{5,20}$/.test(pixelId)) return { ok: false, error: "invalid_pixel" };
  if (testCode && !/^[A-Za-z0-9_-]{3,40}$/.test(testCode)) return { ok: false, error: "invalid_test_code" };
  if (token && (token.length < 20 || token.length > 1000 || /\s/.test(token))) return { ok: false, error: "token_failed" };

  if (token) {
    const put = await putSecret(supabase, META_TOKEN_SECRET, token);
    if (!put.ok) return { ok: false, error: put.error === "forbidden" ? "forbidden" : "token_failed" };
  }
  const hasToken = token ? true : (await secretStatuses(supabase, [META_TOKEN_SECRET])).get(META_TOKEN_SECRET)?.configured === true;
  const enabled = input?.enabled === true;
  if (enabled && !pixelId) return { ok: false, error: "pixel_required" };
  if (enabled && !hasToken) return { ok: false, error: "token_required" };
  const testMode = input?.testMode === true && testCode !== "";

  const events = Object.fromEntries(META_TOGGLES.map((k) => [k, input?.events?.[k] !== false]));
  const { data: before } = await supabase.from("meta_config")
    .select("enabled, pixel_id, test_mode, test_event_code, events, capi_ready").eq("id", true).maybeSingle();
  const after = {
    enabled, pixel_id: pixelId, test_mode: testMode, test_event_code: testCode,
    events: events as unknown as Json, capi_ready: hasToken,
  };
  const { error } = await supabase.from("meta_config")
    .update({ ...after, updated_at: new Date().toISOString(), updated_by: adminId }).eq("id", true);
  if (error) return { ok: false, error: "generic" };
  await logAudit(supabase, {
    actorId: adminId,
    action: !before?.enabled && enabled ? "admin.meta_enabled" : before?.enabled && !enabled ? "admin.meta_disabled" : "admin.meta_saved",
    entityType: "meta_config", entityId: "main",
    before: (before ?? {}) as Record<string, unknown>,
    // The token is never audited — only whether one was (re)stored.
    after: { ...after, token_replaced: Boolean(token) },
  }).catch(() => undefined);
  revalidateTag("meta-config");
  revalidatePath(PAGE);
  return { ok: true };
}

export async function clearMetaTokenAction(): Promise<Result> {
  const admin = await requireAdmin();
  if (!admin) return { ok: false, error: "forbidden" };
  await clearSecret(admin.supabase, META_TOKEN_SECRET);
  // Without a token the Conversions API cannot run: the integration turns off.
  await admin.supabase.from("meta_config").update({ capi_ready: false, enabled: false, updated_at: new Date().toISOString(), updated_by: admin.adminId }).eq("id", true);
  await logAudit(admin.supabase, { actorId: admin.adminId, action: "admin.meta_token_cleared", entityType: "meta_config", entityId: "main" }).catch(() => undefined);
  revalidateTag("meta-config");
  revalidatePath(PAGE);
  return { ok: true };
}

export type MetaTestResult = { ok: true; mode: "validated" | "test_event"; pixelName: string | null } | { ok: false; error: string };

/**
 * Uses the STORED Pixel id and token. Without a test code it only checks
 * that the token may use the Pixel (no event is sent). With a test code it
 * sends one PageView marked with it — visible under Test Events, not counted.
 */
export async function testMetaConnectionAction(): Promise<MetaTestResult> {
  const admin = await requireAdmin();
  if (!admin) return { ok: false, error: "forbidden" };
  const { supabase } = admin;
  const { data: c } = await supabase.from("meta_config").select("pixel_id, test_event_code").eq("id", true).maybeSingle();
  const token = await readSecret(supabase, META_TOKEN_SECRET);
  if (!c?.pixel_id || !token) return { ok: false, error: "not_configured" };
  const res = await testMetaConnection(c.pixel_id, token, c.test_event_code || null);
  await supabase.from("meta_config").update({
    last_test_at: new Date().toISOString(), last_test_ok: res.ok,
    last_test_message: res.ok ? (res.mode === "test_event" ? "test_event_sent" : "token_valid") : res.error,
  }).eq("id", true);
  revalidatePath(PAGE);
  return res;
}
