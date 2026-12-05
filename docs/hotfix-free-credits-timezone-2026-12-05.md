# Hotfix — free credits & timezone — 05.12.2026 (migration 0195)

## 1. Free credits
**Cause of 30+ instead of 10.** Two independent grants:
- `handle_new_user()` (the `auth.users` trigger — e-mail, Google OAuth, any method) granted
  `get_welcome_credits()` = `app_settings.user_defaults.welcome_credits` = **25** at registration
  (`source: signup`), before any verification;
- the welcome survey bonus (`claim_welcome_bonus`, `app_settings.welcome_bonus.amount` = **10**) added 10.
- `bootstrap_current_user()` (recovery path) granted the same 25 (`source: bootstrap_recovery`).
- Plan Free showed `monthly_credits = 10` "/mies." — nothing ever granted it (no cron, no Stripe price), it was copy only.

**Rule now (0195).**
- Registration (any method) and e-mail verification: wallet created at **0**, no grant.
- The single free grant: survey bonus from the admin config `welcome_bonus` (Admin → Rejestracja i bonus
  powitalny, now 10), through `apply_credit_transaction()`, after a verified e-mail and a valid survey.
- `claim_welcome_bonus`: per-user advisory lock (double click / parallel requests / several tabs → one +10),
  `not_verified` refused, once per ACCOUNT (any claimed offer of any campaign version, or any earlier
  `welcome_survey_bonus` ledger entry, closes it — a new workspace or a new campaign does not reopen it),
  required survey questions re-checked in SQL (`missing_answer`), amount taken from the offer row, never from
  the request. `ensure_welcome_bonus_offer` never opens a second offer after a claim.
- `get_welcome_credits()` now returns the bonus amount; the registration form reads the same
  `welcome_bonus` row (publicly readable settings, no new grants) and shows "Odbierz 10 … po weryfikacji…",
  `user_defaults.welcome_credits` = 0, Free `monthly_credits` = 0.
- Copy PL/EN/DE: "Odbierz 10 darmowych kredytów po weryfikacji konta i wypełnieniu krótkiej ankiety."; Free plan
  card "Darmowe kredyty po weryfikacji konta i krótkiej ankiecie"; "bez miesięcznych kredytów".

Untouched: paid plans and their credits, renewals, tranches, top-ups, admin grants, the ledger function,
existing transactions and balances (PROD before/after: wallets sum 51 320.75, 561 transactions, lots sum
51 320.75 — identical; `apply_credit_transaction` definition hash identical).

**Rollback.** Re-apply the previous bodies (header of `supabase/migrations/0195_free_credits_single_bonus.sql`),
`user_defaults.welcome_credits` → 25, Free `monthly_credits` → 10.

**Affected accounts (read-only, nothing changed).** 4 accounts received the 25 at registration; 3 are internal /
admin. One real customer (registered 05.12.2026, unpaid) has 25 + 10 = 35 granted, 4 spent, balance 31.
Proposal: leave it (goodwill) or a manual admin debit of 25 after a decision — not done automatically.
No unclaimed live offers with old values.

**Not changed (legal/CMS content, owner to review):** Regulamin "Kredyty powitalne przyznawane po założeniu
Konta"; CMS page "O nas" "Darmowe kredyty na start" (editor content).

## 2. Timezone
**Cause.** The shared `formatDate()` (≈60 views: credit history, transactions, admin lists…) and a set of
views (notifications bell, library, gallery, image details, support chat, CRM notes, finance, plan change,
search) formatted without `timeZone`, so on Vercel (UTC) they printed UTC — one hour early in winter, two in
summer. "Today" / "this month" boundaries (`setHours(0)` on a UTC server) and the dashboard chart day buckets
(`toISOString().slice(0,10)`) were UTC days.

**Fix.** `lib/timezone.ts` (`APP_TIME_ZONE = "Europe/Warsaw"`, `startOfWarsawDay`, `startOfWarsawMonth`,
`warsawDayKey`) via `Intl.DateTimeFormat` with the zone name (DST automatic, no fixed offset);
`timeZone: "Europe/Warsaw"` in `formatDate` and the views above; relative "wczoraj" by Warsaw calendar.
Telegram / e-mail / notify already used Warsaw (`formatWarsaw`). DB, API, billing, cron, Stripe and Meta
timestamps stay UTC. Same output on server and client (no hydration drift).

## Tests
`test:timezone` (25 cases, run under TZ=UTC and TZ=America/New_York), `test:freecredits:sql` (26),
plus typecheck, build, i18n scopes, onboarding, signup, credits, ledger, ledger:sql, pricing, pricingcards,
stripe, meta, meta:sql, trialwm (admin/pipeline/sql), retouchforensic, grovshot-shot, thumbnail,
librarypages, quickregen, admincrm, cms. Pre-existing failures (identical on the untouched tree):
`test:planpage` (checkout.ts hash lock), `test:trialwm:ui` C10, `test:trialwm:unlock` (stub build error).
