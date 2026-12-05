# Meta Pixel & Conversions API — 05.12.2026 (migration 0194)

Isolated module. **Off by default** (`meta_config.enabled = false`). Generators, prompts, models, prices,
credits and Stripe settlement are untouched; events are captured by DB triggers wrapped in
`exception when others` (a Meta problem can never fail a generation, payment or registration).

## Where
- Admin: **Marketing → Integracje marketingowe** (`/admin/marketing`): switch, Pixel ID, CAPI token
  (Vault, write-only, shown as `…last4`), test mode + Test Event Code, per-event switches,
  „Testuj połączenie”, status / last success / last error, diagnostics (last 100 events, 14-day retention).
- Consent: banner + settings (`components/marketing/consent.tsx`), cookie `ecs_consent`
  (version `2026-12-05`, 12 months, GPC = refusal); footer and Settings link „Ustawienia cookies”.
  **Google Analytics now loads only after analytics consent.**

## Activation
1. Events Manager → Pixel ID + „Wygeneruj token dostępu” (Conversions API).
2. Paste both, turn on test mode with the Test Event Code, „Testuj połączenie” → check Test Events.
3. Turn test mode off, enable the integration. Takes effect within 60 s, no redeploy.

## Events
PageView, ViewContent (tool / pricing) — Pixel + CAPI with a shared `event_id`;
CompleteRegistration, StartTrial (welcome credits claimed), FirstGeneration (once per account),
GenerationCompleted (tool id only), InitiateCheckout, Subscribe (first paid subscription),
Purchase (confirmed Stripe payment: `subscription_first` / `plan_change` / `topup` /
`subscription_renewal` — the last behind its own switch). No event for failed generations, free,
failed or test-mode (Stripe customer `livemode = false`) payments. Excluded: admins, internal
workspaces, `/admin`, `/auth`, `/api`, previews, token pages, non-production deploys.

## Consent and privacy
Nothing is sent before a marketing „yes”. Server events of a signed-in user wait as
`awaiting_consent` (expire after 7 days); refusal / withdrawal cancels pending rows and deletes
the stored attribution. Matching data: SHA-256 of e-mail and account id, IP and user agent,
`_fbp` / `_fbc`. No prompts, photos, product names or library contents. Outbox: 5 attempts with
backoff (1 m, 5 m, 30 m, 2 h); cron `grovbase-meta-outbox` every 5 min.

## Requires legal verification (owner)
- **Polityka cookies says „nie stosujemy pikseli reklamowych (np. Meta)” — update before enabling.**
  Privacy policy: add Meta Platforms Ireland as a recipient (Pixel / CAPI), the legal basis
  (consent), transfer to the USA (DPF), retention.
- Retention of the consent proof log (`marketing_consent_log`) is not limited yet.
- Attribution stores IP and user agent for up to 180 days.
- Banner texts PL/EN/DE are a proposal for review.

## Tests
`test:meta` (55: allowlist, hashing, event shape, safe error codes, consent cookie, no token in
client files), `test:meta:sql` (consent gating, withdrawal, dedup, triggers, payments, retries,
test mode, admin-only RLS), plus regression: i18n scopes, nav, legal render, public pages,
settings, cms, homelayout, stripe, analytics; typecheck, build.
