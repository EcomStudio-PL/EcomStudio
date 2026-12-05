/**
 * META PIXEL & CONVERSIONS API — pure helpers (05.12.2026, 0194).
 * No network, no database: what leaves for Meta is built here, so this is
 * where "only safe parameters" and "no token / no person" are pinned.
 * SQL side (consent gating, dedup, triggers, retries): test:meta:sql.
 */
import {
  META_EVENTS, buildCapiEvent, isTrackablePath, outcomeOf, safeCustomData,
  sanitizeEventPath, viewContentFor, fbcFromClickId, BROWSER_EVENT_ID, type ClaimedEvent,
} from "@/lib/marketing/meta-events";
import {
  CONSENT_VERSION, attributionFromUrl, currentConsent, parseConsent, readCookie, serializeConsent,
} from "@/lib/marketing/consent";
import fs from "node:fs";

let failed = 0, passed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else { failed++; console.error(`FAIL ${name}`, detail ?? ""); }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ── A. addresses ─────────────────────────────────────────────────────────
for (const p of ["/admin", "/admin/marketing", "/auth/callback", "/api/x", "/podglad/abc", "/wypisz-sie", "/potwierdz-zapis"])
  check(`A1 excluded ${p}`, !isTrackablePath(p));
for (const p of ["/", "/plany", "/narzedzia/packshot", "/generator"]) check(`A2 tracked ${p}`, isTrackablePath(p));
check("A3 uuid stripped", sanitizeEventPath("/produkty/3f2b6c1e-1a2b-4c3d-8e9f-0123456789ab/edytuj") === "/produkty/:id/edytuj");
check("A4 query and hash dropped", sanitizeEventPath("/plany?email=a@b.pl&utm_source=x#k") === "/plany");
check("A5 viewContent pricing", viewContentFor("/plany") === "pricing");
check("A6 viewContent tools", viewContentFor("/narzedzia/packshot") === "packshot" && viewContentFor("/generator") === "custom_prompt" && viewContentFor("/k/ecommerce/thumbnail") === "thumbnail");
check("A7 viewContent none", viewContentFor("/") === null && viewContentFor("/biblioteka") === null);
check("A8 browser event id", BROWSER_EVENT_ID.test("pv:0b9c1e2f-aaaa") && !BROWSER_EVENT_ID.test("purchase:1") && !BROWSER_EVENT_ID.test("pv:<script>"));

// ── B. custom data allowlist ─────────────────────────────────────────────
const gen = safeCustomData("GenerationCompleted", { tool: "packshot", prompt: "secret prompt", product_name: "X", image_url: "https://x" });
check("B1 generation: tool only", eq(gen, { tool: "packshot" }), gen);
check("B2 unknown tool → other", eq(safeCustomData("FirstGeneration", { tool: "my product name" }), { tool: "other" }));
const pur = safeCustomData("Purchase", { value: "49.999", currency: "usd", purchase_type: "topup", plan: "pro", email: "a@b.pl", workspace_name: "Shop" });
check("B3 purchase money + type, no email", eq(pur, { value: 50, currency: "USD", purchase_type: "topup", plan: "pro" }), pur);
check("B4 negative value dropped", safeCustomData("Purchase", { value: -5, currency: "PLN" }).value === undefined);
check("B5 bad currency dropped", safeCustomData("Purchase", { value: 1, currency: "dollars" }).currency === undefined);
check("B6 PageView carries nothing", eq(safeCustomData("PageView", { content_name: "x", path: "/a" }), {}));
check("B7 unsafe text dropped", safeCustomData("Subscribe", { plan: "pro plan <b>" }).plan === undefined);
check("B8 every event has an allowlist", META_EVENTS.every((e) => typeof safeCustomData(e, {}) === "object"));

// ── C. CAPI event shape ──────────────────────────────────────────────────
const hex = "a".repeat(64);
const row: ClaimedEvent = {
  id: "1", event_id: "purchase:abc", event_name: "Purchase", event_time: 1764950400.7, path: "/plany?x=1",
  custom_data: { value: 19, currency: "USD", purchase_type: "subscription_first", prompt: "nope" },
  action_source: "website", test: false, attempts: 0, em: hex, external_id: hex,
  fbp: "fb.1.1764950400000.123456789", fbc: "fb.1.1764950400000.AbCdEfGhIjKl", ip: "203.0.113.7", ua: "Mozilla/5.0",
};
const ev = buildCapiEvent(row, "https://grovbase.com");
check("C1 website with UA", ev.action_source === "website" && ev.event_source_url === "https://grovbase.com/plany", ev);
check("C2 hashed only", eq(ev.user_data.em, [hex]) && eq(ev.user_data.external_id, [hex]));
check("C3 no raw email anywhere", !JSON.stringify(ev).includes("@"));
check("C4 custom data filtered", eq(ev.custom_data, { value: 19, currency: "USD", purchase_type: "subscription_first" }), ev.custom_data);
check("C5 integer event_time", ev.event_time === 1764950400);
check("C6 same event_id (dedup key)", ev.event_id === "purchase:abc");
const renewal = buildCapiEvent({ ...row, action_source: "system_generated", ua: null, ip: null }, "https://grovbase.com");
check("C7 renewal system_generated, no url", renewal.action_source === "system_generated" && !("event_source_url" in renewal));
const noUa = buildCapiEvent({ ...row, ua: null }, "https://grovbase.com");
check("C8 website without UA → system_generated", noUa.action_source === "system_generated");
const bad = buildCapiEvent({ ...row, em: "plain@mail.com", external_id: "user-id", fbp: "garbage" }, "https://grovbase.com");
check("C9 unhashed identifiers refused", !bad.user_data.em && !bad.user_data.external_id && !bad.user_data.fbp, bad.user_data);
check("C10 fbc from fbclid", fbcFromClickId("AbCdEfGhIjKl", 1000) === "fb.1.1000.AbCdEfGhIjKl" && fbcFromClickId("x", 1) === null);

// ── D. Meta's answer → safe code ─────────────────────────────────────────
check("D1 ok", outcomeOf(200, { events_received: 2 }).ok);
check("D2 200 without receipt retried", eq(outcomeOf(200, {}), { ok: false, error: "meta_not_received", retryable: true }));
const auth = outcomeOf(400, { error: { code: 190, error_subcode: 463, message: "token EAAB... expired for user a@b.pl" } });
check("D3 code only, no message", eq(auth, { ok: false, error: "meta_190_463", retryable: false }), auth);
check("D4 429/5xx retryable", (outcomeOf(429, null) as { retryable: boolean }).retryable && (outcomeOf(503, null) as { retryable: boolean }).retryable);
check("D5 throttle code retryable", (outcomeOf(400, { error: { code: 17 } }) as { retryable: boolean }).retryable);

// ── E. consent cookie ────────────────────────────────────────────────────
const id = "0b9c1e2f-1a2b-4c3d-8e9f-0123456789ab";
const raw = serializeConsent({ version: CONSENT_VERSION, analytics: false, marketing: true, id, ts: 1764950400000 });
const back = parseConsent(raw);
check("E1 round trip", !!back && back.marketing && !back.analytics && back.id === id && back.ts === 1764950400000, back);
check("E2 garbage refused", parseConsent("1~11~x~y") === null && parseConsent("") === null && parseConsent("a~21~" + id + "~z") === null);
check("E3 old version = ask again", currentConsent(raw.replace(CONSENT_VERSION, "2020-01-01")) === null && currentConsent(raw) !== null);
check("E4 readCookie", readCookie(`a=1; ecs_consent=${encodeURIComponent(raw)}; b=2`, "ecs_consent") !== null && readCookie("a=1", "ecs_consent") === null);
const attr = attributionFromUrl("https://grovbase.com/plany?utm_source=fb&utm_campaign=<x>&fbclid=AbCdEfGhIjKl&email=a@b.pl", 5);
check("E5 attribution keeps utm + fbclid only", !!attr && attr.utm.utm_source === "fb" && attr.utm.utm_campaign === "x" && attr.fbclid === "AbCdEfGhIjKl" && attr.landing === "/plany" && !JSON.stringify(attr).includes("@"), attr);
check("E6 no params → nothing stored", attributionFromUrl("https://grovbase.com/?q=1", 5) === null);

// ── F. the token never reaches a client file ─────────────────────────────
const clientFiles = ["components/admin/meta-integration.tsx", "components/marketing/meta-pixel.tsx", "components/marketing/consent.tsx", "lib/marketing/meta-events.ts", "lib/marketing/consent.ts"];
for (const f of clientFiles) {
  const src = fs.readFileSync(f, "utf8");
  check(`F1 ${f}: no token read`, !/readSecret|capi_token|access_token|SERVICE_ROLE/.test(src));
}
const admin = fs.readFileSync("app/actions/meta-admin.ts", "utf8");
check("F2 panel exposes only status of the token", /lastFour/.test(admin) && !/token:\s*await readSecret/.test(admin));
check("F3 audit omits the token", /token_replaced: Boolean\(token\)/.test(admin) && !/after: \{[^}]*\btoken,/.test(admin));
const capi = fs.readFileSync("lib/server/meta/capi.ts", "utf8");
check("F4 capi module is server-only", /import "server-only"/.test(capi));
check("F5 no token in logs", !/console\.(log|error|warn)\([^)]*token/i.test(capi));

console.log(`meta tests: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
