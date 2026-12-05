import "server-only";
import { after } from "next/server";
import { createClient as createAnonClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/database.types";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabase/config";
import type { Client } from "@/lib/services/workspace";
import { dispatchToken } from "@/lib/server/server-token";
import { readSecret, secretName } from "@/lib/server/secret-store";
import { SITE_URL } from "@/lib/site";
import {
  ATTR_COOKIE, CONSENT_COOKIE, currentConsent, parseAttribution, readCookie, type Consent,
} from "@/lib/marketing/consent";
import {
  META_GRAPH_VERSION, buildCapiEvent, fbcFromClickId, outcomeOf,
  type CapiEvent, type ClaimedEvent, type SendOutcome,
} from "@/lib/marketing/meta-events";

/**
 * META CONVERSIONS API — the server half (05.12.2026, migration 0194).
 *
 * Nothing in here is on the path of a business operation. Server events are
 * queued by database triggers; this module only DRAINS the queue — after a
 * response (`scheduleMetaFlush`) or from the 5-minute cron — so a slow,
 * failing or misconfigured Meta can delay nothing, fail nothing and repeat
 * nothing a customer did. Every function here swallows its own errors.
 *
 * THE TOKEN lives in Vault (`grovbase.meta.capi_token`, the secret store) and
 * is read only here, to sign a request, and only in the request BODY — never
 * a URL (URLs end up in logs), never a log line, never a response.
 *
 * ONLY PRODUCTION SENDS. Preview and development deployments neither load
 * the Pixel nor call Meta (`metaEnvAllowed`), so a test run cannot reach the
 * real ad account. Test mode is the way to see events in Events Manager
 * without counting them: every server event then carries test_event_code.
 */

export const META_TOKEN_SECRET = secretName("meta", "capi_token");
const ENDPOINT = "https://graph.facebook.com";
const TIMEOUT_MS = 8_000;
const BATCH = 50;

/** Production only — VERCEL_ENV is set by the platform, not by a visitor. */
export function metaEnvAllowed(): boolean {
  return process.env.VERCEL_ENV === "production";
}

export function serverClient(): Client {
  return createAnonClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as Client;
}

/* ── the browser context of a request (only used with marketing consent) ── */

export type RequestContext = {
  consent: Consent | null;
  ip: string | null;
  ua: string | null;
  fbp: string | null;
  fbc: string | null;
  utm: Record<string, string>;
  landing: string | null;
};

export function requestContext(headers: Headers): RequestContext {
  const cookie = headers.get("cookie");
  const consent = currentConsent(readCookie(cookie, CONSENT_COOKIE));
  const attr = parseAttribution(readCookie(cookie, ATTR_COOKIE));
  const fwd = headers.get("x-forwarded-for");
  const ip = (fwd?.split(",")[0] ?? "").trim() || headers.get("x-real-ip") || null;
  const fbc = readCookie(cookie, "_fbc") ?? fbcFromClickId(attr?.fbclid, attr?.ts || Date.now());
  return {
    consent,
    ip: ip && ip.length <= 64 ? ip : null,
    ua: (headers.get("user-agent") ?? "").slice(0, 512) || null,
    fbp: readCookie(cookie, "_fbp"),
    fbc,
    utm: (attr?.utm ?? {}) as Record<string, string>,
    landing: attr?.landing ?? null,
  };
}

/** What may be stored / sent for a consenting browser. */
export function contextJson(ctx: RequestContext): Json {
  return {
    ip: ctx.ip, ua: ctx.ua, fbp: ctx.fbp, fbc: ctx.fbc, utm: ctx.utm, landing: ctx.landing,
  } as unknown as Json;
}

/* ── one request to Meta ────────────────────────────────────────────────── */

export async function postEvents(
  pixelId: string, token: string, events: CapiEvent[], testEventCode: string | null,
): Promise<SendOutcome> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${ENDPOINT}/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        data: events,
        access_token: token,
        ...(testEventCode ? { test_event_code: testEventCode } : {}),
      }),
      signal: ctrl.signal,
      cache: "no-store",
    });
    const body = await res.json().catch(() => null);
    return outcomeOf(res.status, body);
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === "AbortError" ? "timeout" : "network", retryable: true };
  } finally {
    clearTimeout(timer);
  }
}

/* ── draining the outbox ────────────────────────────────────────────────── */

type Claim = { config: { pixel_id: string; test_event_code: string | null } | null; events: ClaimedEvent[] };

export type FlushResult = { ran: boolean; sent: number; failed: number; reason?: string };

/** Never throws. Up to `rounds` × 50 events per call. */
export async function flushMetaOutbox(supabase: Client = serverClient(), rounds = 3): Promise<FlushResult> {
  const out: FlushResult = { ran: false, sent: 0, failed: 0 };
  try {
    if (!metaEnvAllowed()) return { ...out, reason: "non_production" };
    const token = dispatchToken();
    if (!token) return { ...out, reason: "no_server_token" };
    const capiToken = await readSecret(supabase, META_TOKEN_SECRET);
    if (!capiToken) return { ...out, reason: "no_capi_token" };
    out.ran = true;
    for (let i = 0; i < rounds; i++) {
      const { data, error } = await supabase.rpc("meta_outbox_claim", { p_token: token, p_limit: BATCH });
      if (error) { out.reason = "claim_failed"; break; }
      const claim = data as unknown as Claim;
      if (!claim?.config || !Array.isArray(claim.events) || claim.events.length === 0) break;
      const results: { id: string; ok: boolean; error?: string; retryable?: boolean }[] = [];
      // Test and live events never share a request: test_event_code applies
      // to a whole request.
      for (const test of [false, true]) {
        const rows = claim.events.filter((e) => e.test === test);
        if (rows.length === 0) continue;
        const outcome = await postEvents(claim.config.pixel_id, capiToken,
          rows.map((r) => buildCapiEvent(r, SITE_URL)), test ? claim.config.test_event_code : null);
        for (const r of rows) {
          results.push(outcome.ok ? { id: r.id, ok: true } : { id: r.id, ok: false, error: outcome.error, retryable: outcome.retryable });
        }
        if (outcome.ok) out.sent += rows.length; else out.failed += rows.length;
      }
      await supabase.rpc("meta_outbox_done", { p_token: token, p_results: results as unknown as Json });
      if (claim.events.length < BATCH) break;
    }
  } catch (e) {
    console.error("meta.flush", e instanceof Error ? e.name : "error");
    out.reason = "error";
  }
  return out;
}

/** After the response — never on a customer's time. Outside a request scope
 *  (scripts, tests) it does nothing; the cron picks the rows up. */
export function scheduleMetaFlush(): void {
  if (!metaEnvAllowed()) return;
  try {
    after(() => flushMetaOutbox().then(() => undefined, () => undefined));
  } catch {
    /* no request scope */
  }
}

/* ── "Testuj połączenie" ────────────────────────────────────────────────── */

export type ConnectionTest =
  | { ok: true; mode: "validated" | "test_event"; pixelName: string | null }
  | { ok: false; error: string };

/**
 * Without a test code: one read of the Pixel (dataset) with the token —
 * proves the token may use this Pixel, sends NO event. With a test code: one
 * PageView marked with it, which shows up under Test Events and is not
 * counted as a real event.
 */
export async function testMetaConnection(
  pixelId: string, token: string, testEventCode: string | null,
): Promise<ConnectionTest> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${ENDPOINT}/${META_GRAPH_VERSION}/${encodeURIComponent(pixelId)}?fields=id,name`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: ctrl.signal,
      cache: "no-store",
    });
    const body = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown } | null;
    if (!res.ok || String(body?.id ?? "") !== pixelId) {
      const o = outcomeOf(res.status, body);
      return { ok: false, error: o.ok ? "pixel_mismatch" : o.error };
    }
    const pixelName = typeof body?.name === "string" ? body.name.slice(0, 120) : null;
    if (!testEventCode) return { ok: true, mode: "validated", pixelName };
    const sent = await postEvents(pixelId, token, [{
      event_name: "PageView",
      event_time: Math.floor(Date.now() / 1000),
      event_id: `test:${crypto.randomUUID()}`,
      action_source: "website",
      event_source_url: `${SITE_URL.replace(/\/$/, "")}/`,
      user_data: { client_user_agent: "GrovBase connection test" },
    }], testEventCode);
    return sent.ok ? { ok: true, mode: "test_event", pixelName } : { ok: false, error: sent.error };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === "AbortError" ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}
