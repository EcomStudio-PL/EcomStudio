import "server-only";
import type { Client } from "@/lib/services/workspace";
import { grovshotImagePrice, grovshotPrices } from "@/lib/server/tool-prices";
import { readEngineState } from "@/lib/server/grovshot-v2/settings";

/**
 * GROVSHOT — THE CUSTOMER'S FAILED-SHOT NOTICES (0187). Server state, so a
 * notice survives a refresh, another tab and another device, until the shot
 * is delivered by a retry or the customer dismisses that notice. Codes and
 * numbers only — the client words them (PL/EN/DE); never a raw provider error,
 * a prompt or an internal id beyond the order's own.
 *
 * `price` is the retry's price (the single-shot rate at the order's size —
 * no analysis), shown on the tile before the customer confirms; null when the
 * shot cannot be retried.
 */

export const MISS_REASONS = ["blocked", "safety", "insufficient_credits", "reference_changed", "quality_failed", "expired", "unavailable", "order_failed"] as const;
export type MissReason = (typeof MISS_REASONS)[number];

export type FailedShot = {
  runId: string; shot: number; attemptRunId: string; reason: MissReason; retryable: boolean;
  charge: "not_charged" | "refunded" | "charged"; attempts: number; hadVersion: boolean;
  aspectRatio: string; resolution: string; ordered: number; at: string; price: number | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RATIO = /^\d{1,2}:\d{1,2}$/;

export function parseFailedShots(raw: unknown): Omit<FailedShot, "price">[] | null {
  const items = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  const out: Omit<FailedShot, "price">[] = [];
  for (const x of items as Record<string, unknown>[]) {
    if (!x || typeof x !== "object") continue;
    const runId = String(x.run_id ?? ""), attemptRunId = String(x.attempt_run_id ?? "");
    const shot = Number(x.shot);
    if (!UUID.test(runId) || !UUID.test(attemptRunId) || !Number.isInteger(shot) || shot < 0 || shot > 10) continue;
    const reason = (MISS_REASONS as readonly string[]).includes(String(x.reason)) ? (x.reason as MissReason) : "unavailable";
    const charge = x.charge === "refunded" ? "refunded" : x.charge === "charged" ? "charged" : "not_charged";
    out.push({
      runId, shot, attemptRunId, reason, retryable: x.retryable === true && shot > 0, charge,
      attempts: Math.max(1, Number(x.attempts) || 1), hadVersion: x.had_version === true,
      aspectRatio: RATIO.test(String(x.aspect_ratio ?? "")) ? String(x.aspect_ratio) : "1:1",
      resolution: typeof x.resolution === "string" ? x.resolution.slice(0, 8) : "",
      ordered: Math.max(0, Math.min(10, Number(x.ordered) || 0)), at: typeof x.at === "string" ? x.at : "",
    });
  }
  return out;
}

/** The single-shot price per size, exactly as startShotRegen quotes it. */
async function retryPrices(supabase: Client, sizes: string[]): Promise<Map<string, number | null>> {
  const prices = await grovshotPrices(supabase);
  const out = new Map<string, number | null>();
  let state: Awaited<ReturnType<typeof readEngineState>> | null = null;
  for (const size of sizes) {
    let unit = grovshotImagePrice(prices, size);
    if (unit === null) {
      state ??= await readEngineState(supabase).catch(() => null);
      unit = state?.model?.pricing[size] ?? null;
    }
    out.set(size, typeof unit === "number" && unit > 0 ? unit : null);
  }
  return out;
}

export async function readFailedShots(supabase: Client, workspaceId: string): Promise<FailedShot[] | null> {
  const { data, error } = await supabase.rpc("grovshot_failed_shots", { p_workspace_id: workspaceId });
  if (error) return null;
  const items = parseFailedShots(data);
  if (!items) return null;
  const sizes = [...new Set(items.filter((i) => i.retryable).map((i) => i.resolution))];
  const price = sizes.length ? await retryPrices(supabase, sizes) : new Map<string, number | null>();
  return items.map((i) => ({ ...i, price: i.retryable ? price.get(i.resolution) ?? null : null }));
}

export async function dismissFailedShot(supabase: Client, runId: string, shot: number, attemptRunId: string): Promise<boolean> {
  if (!UUID.test(runId) || !UUID.test(attemptRunId) || !Number.isInteger(shot) || shot < 0 || shot > 10) return false;
  const { data, error } = await supabase.rpc("grovshot_failed_shot_dismiss", { p_run_id: runId, p_shot: shot, p_attempt_run_id: attemptRunId });
  return !error && (data as { ok?: boolean } | null)?.ok === true;
}
