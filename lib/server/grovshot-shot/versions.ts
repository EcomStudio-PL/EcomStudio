import "server-only";
import type { Client } from "@/lib/services/workspace";
import { ENGINE_IMPLEMENTATIONS, isEngineImpl, parseRelease, type EngineRelease } from "@/lib/grovshot-shot/engine-versions";

/**
 * GROVSHOT → Wersje silnika — the admin's read (0187): every release, the
 * publication history, how many orders each one ran, the orders started
 * before version control, the orders the stale sweep will not close, and
 * whether the LIVE settings / active knowledge differ from production (an
 * edit there reaches customers only once a release with it is published).
 */

export type VersionRow = EngineRelease & {
  description: string; created_at: string; published_at: string | null; archived_at: string | null; orders: number;
  runnable: boolean; implLabel: string | null;
};
export type VersionEvent = { id: string; version_id: string; action: string; from_version_id: string | null; note: string | null; at: string; actor: string | null };
export type VersionsAdmin = {
  versions: VersionRow[]; events: VersionEvent[]; unpinnedOrders: number;
  drift: { settings: boolean; knowledge: boolean } | null;
  stale: { id: string; status: string; created_at: string }[];
  implementations: { id: string; label: string; replays: readonly string[] }[];
};

/** Key-order independent JSON (jsonb does not keep the order an admin typed). */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

export async function readEngineVersions(supabase: Client): Promise<VersionsAdmin | null> {
  const [{ data, error }, { data: live }, { data: kb }, { data: stale }] = await Promise.all([
    supabase.rpc("grovshot_engine_versions_list"),
    supabase.from("app_settings").select("value").eq("key", "grovshot_shot").maybeSingle(),
    supabase.from("knowledge_versions").select("id").eq("tool_key", "grovshot_shot").eq("active", true).maybeSingle(),
    supabase.rpc("grovshot_stale_review"),
  ]);
  if (error || !data) return null;
  const raw = data as { versions?: unknown[]; events?: unknown[]; unpinned_orders?: number };
  const versions: VersionRow[] = [];
  for (const v of raw.versions ?? []) {
    const r = parseRelease(v);
    if (!r) continue;
    const x = v as Record<string, unknown>;
    versions.push({
      ...r, description: String(x.description ?? ""), created_at: String(x.created_at ?? ""),
      published_at: typeof x.published_at === "string" ? x.published_at : null, archived_at: typeof x.archived_at === "string" ? x.archived_at : null,
      orders: Number(x.orders) || 0, runnable: isEngineImpl(r.engine_impl) && r.models.image?.identifier === ENGINE_IMPLEMENTATIONS[r.engine_impl].imageModel,
      implLabel: isEngineImpl(r.engine_impl) ? ENGINE_IMPLEMENTATIONS[r.engine_impl].label : null,
    });
  }
  const production = versions.find((v) => v.status === "production") ?? null;
  return {
    versions,
    events: (raw.events ?? []) as VersionEvent[],
    unpinnedOrders: Number(raw.unpinned_orders) || 0,
    drift: production ? {
      settings: canonical(production.settings) !== canonical(live?.value ?? null),
      knowledge: production.kb_version_id !== (kb?.id ?? null),
    } : null,
    stale: (Array.isArray(stale) ? stale : []) as VersionsAdmin["stale"],
    implementations: Object.entries(ENGINE_IMPLEMENTATIONS).map(([id, i]) => ({ id, label: i.label, replays: i.replays })),
  };
}
