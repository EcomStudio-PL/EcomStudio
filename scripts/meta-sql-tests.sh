#!/usr/bin/env bash
#
# META ADS (0194), PROVEN AGAINST A REAL POSTGRES.
#
# 0194 is loaded VERBATIM (twice: it must re-run cleanly) on the shape of the
# tables its triggers read (profiles, workspaces, generation_jobs, payments,
# subscription_plans, welcome_bonus_offers) with is_admin / server_call_ok /
# finance_is_internal extracted from their own migrations. What has to hold:
#   · OFF by default: no trigger queues anything, the browser gets no Pixel;
#   · consent is the gate: unknown → awaiting_consent, "no" → nothing queued /
#     everything cancelled + attribution deleted, "yes" → released;
#   · one row per fact (generation, first generation ONCE, purchase, subscribe
#     once, trial, registration) — a replay inserts nothing;
#   · failed generations, free / test payments, staff and internal workspaces
#     are never reported; renewals have their own switch;
#   · a fault inside the module never fails the business write;
#   · clients can neither read the token-gated functions nor the tables;
#   · the claim hashes the e-mail in the database and cancels a withdrawn
#     person's events; done/backoff/retention behave.
#
#   bash scripts/pg-harness-up.sh && npm run test:meta:sql
set -euo pipefail

PGSOCK="${PGSOCK:-/tmp/pgtest}"
PGPORT="${PGPORT:-5433}"
DB="${META_DB:-meta_sqltest}"
PSQL0=(psql -h "$PGSOCK" -p "$PGPORT" -U postgres -v ON_ERROR_STOP=1 -X -q -t -A)
PSQL=("${PSQL0[@]}" -d "$DB")

if ! "${PSQL0[@]}" -d postgres -c 'select 1' >/dev/null 2>&1; then
  echo "meta-sql: no harness on $PGSOCK:$PGPORT — run: bash scripts/pg-harness-up.sh" >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M="$ROOT/supabase/migrations"
MIG="$M/0194_meta_marketing.sql"
extract() { awk -v start="^create (or replace )?function public[.]$2[(]" -v stop="$3" '$0 ~ start {on=1} on {print} on && $0 ~ stop {exit}' "$1"; }
IS_ADMIN=$(extract "$M/0002_functions_and_triggers.sql" is_admin '^[$][$];')
SERVER_OK=$(extract "$M/0077_server_only_rpcs.sql" server_call_ok '^end [$][$];')
INTERNAL=$(extract "$M/0176_finance_analytics.sql" finance_is_internal '^[$][$];')
for f in "$IS_ADMIN" "$SERVER_OK" "$INTERNAL"; do [ -n "$f" ] || { echo "meta-sql: extraction failed" >&2; exit 2; }; done

cleanup() { [ "${KEEP_DB:-0}" = "1" ] || "${PSQL0[@]}" -d postgres -c "drop database if exists $DB with (force)" >/dev/null 2>&1 || true; }
trap cleanup EXIT
PGOPTIONS="-c client_min_messages=warning" "${PSQL0[@]}" -d postgres -c "drop database if exists $DB with (force)" >/dev/null
"${PSQL0[@]}" -d postgres -c "create database $DB" >/dev/null

fails=0
check() { if [ "$2" = "$3" ]; then echo "  ✓ $1"; else echo "  ✗ $1 — got [$2], expected [$3]"; fails=$((fails+1)); fi; }
q() { "${PSQL[@]}" -c "set client_min_messages = error; $1" | tail -1; }
as_role() { "${PSQL[@]}" -c "set role $1; set request.jwt.claim.sub = '${3:-}'; $2" 2>&1 | sed -n 's/^.*ERROR:  //p;/ERROR/!p' | head -1; }

UA=00000000-0000-0000-0000-00000000000a   # admin
U1=00000000-0000-0000-0000-000000000001   # customer, consents
U2=00000000-0000-0000-0000-000000000002   # customer, refuses
U3=00000000-0000-0000-0000-000000000003   # customer, never answers
W1=00000000-0000-0000-0000-0000000000b1
W2=00000000-0000-0000-0000-0000000000b2
WA=00000000-0000-0000-0000-0000000000ba
W3=00000000-0000-0000-0000-0000000000b3
PLAN=00000000-0000-0000-0000-0000000000c1
C1=00000000-0000-0000-0000-0000000000d1
C2=00000000-0000-0000-0000-0000000000d2
TOKEN=test-dispatch-token

"${PSQL[@]}" >/dev/null <<SQL
set client_min_messages = warning;
create schema auth;
create schema extensions;
create extension pgcrypto with schema extensions;
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end \$\$;
grant usage on schema public, auth, extensions to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
set search_path = public, extensions;
create function auth.uid() returns uuid language sql stable as
  \$f\$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid \$f\$;
create table public.app_settings (key text primary key, value jsonb);
insert into public.app_settings values ('notifications', jsonb_build_object('dispatch_hash', encode(extensions.digest('$TOKEN', 'sha256'), 'hex'))),
  ('billing', jsonb_build_object('internal_workspace_ids', jsonb_build_array('$W3')));
create table public.profiles (id uuid primary key, role text not null default 'user', email text);
create table public.workspaces (id uuid primary key, owner_id uuid not null references public.profiles(id), created_at timestamptz default now());
create table public.subscription_plans (id uuid primary key, slug text);
create table public.generation_jobs (id uuid primary key default gen_random_uuid(), workspace_id uuid, user_id uuid,
  status text not null default 'pending', tool_mode text, created_at timestamptz default now());
create table public.payments (id uuid primary key default gen_random_uuid(), workspace_id uuid, amount_cents int, currency text,
  status text, provider text, provider_payment_id text, kind text, plan_id uuid, metadata jsonb default '{}'::jsonb,
  billing_period text, stripe_customer_id text, created_at timestamptz default now());
create table public.stripe_customers (workspace_id uuid primary key, stripe_customer_id text unique, livemode boolean not null default false);
create table public.welcome_bonus_offers (id uuid primary key default gen_random_uuid(), user_id uuid, status text,
  reward_amount int, credit_transaction_id uuid);
$IS_ADMIN
$SERVER_OK
$INTERNAL
SQL
"${PSQL[@]}" >/dev/null <<SQL
set client_min_messages = warning;
insert into public.profiles values ('$UA', 'admin', 'Admin@Example.com'), ('$U1', 'user', ' Jan.Kowalski@Example.COM '),
  ('$U2', 'user', 'b@example.com');
insert into public.workspaces (id, owner_id) values ('$W1', '$U1'), ('$W2', '$U2'), ('$WA', '$UA');
insert into public.stripe_customers values ('$W1', 'cus_live1', true), ('$W2', 'cus_test2', false), ('$WA', 'cus_liveA', true);
insert into public.subscription_plans values ('$PLAN', 'pro');
-- History from before the module: U1 already generated once? No — U2 did.
insert into public.generation_jobs (workspace_id, user_id, status, tool_mode) values ('$W2', '$U2', 'completed', 'retouch');
SQL

echo "0194 — loaded verbatim, twice"
"${PSQL[@]}" -c "set client_min_messages = error;" -f "$MIG" >/dev/null
"${PSQL[@]}" -c "set client_min_messages = error;" -f "$MIG" >/dev/null
check "re-runs cleanly: one config row, off, no token, nothing queued" \
  "$(q "select count(*) || '/' || bool_or(enabled)::text || '/' || bool_or(capi_ready)::text from meta_config")/$(q "select count(*) from meta_event_outbox")" "1/false/false/0"

echo "off by default"
q "insert into generation_jobs (workspace_id, user_id, status, tool_mode) values ('$W1', '$U1', 'completed', 'prompts')" >/dev/null
q "insert into profiles values ('00000000-0000-0000-0000-0000000000ee', 'user', 'x@example.com')" >/dev/null
check "while OFF a generation and a signup queue nothing" "$(q "select count(*) from meta_event_outbox")" "0"
check "while OFF the browser gets no Pixel" "$(as_role anon "select coalesce(public.meta_public_config()::text, 'null')")" "null"

echo "admin-only configuration"
check "a customer cannot read the config" "$(as_role authenticated "select count(*) from public.meta_config" "$U1")" "0"
check "a customer cannot switch it on" "$(as_role authenticated "update public.meta_config set enabled = true returning 1" "$U1")" ""
check "a visitor cannot read the outbox" "$(as_role anon "select count(*) from public.meta_event_outbox" | grep -c 'permission denied')" "1"
check "a visitor cannot call the token-gated claim without the token" \
  "$(as_role anon "select public.meta_outbox_claim('wrong', 10)" | grep -c 'forbidden')" "1"
check "nobody but the database calls the internal enqueue" \
  "$(as_role authenticated "select public.meta_enqueue('Purchase','x', null, null, null, null)" "$UA" | grep -c 'permission denied')" "1"
check "an invalid Pixel id is refused by the table" \
  "$(as_role authenticated "update public.meta_config set pixel_id = 'abc'" "$UA" | grep -c 'violates check')" "1"
as_role authenticated "update public.meta_config set enabled = true, pixel_id = '1234567890', capi_ready = true" "$UA" >/dev/null
check "the admin switches it on; the browser now gets the Pixel id (and nothing else)" \
  "$(as_role anon "select public.meta_public_config()::text")" '{"pixel_id": "1234567890", "page_view": true, "view_content": true}'
check "the admin's diagnostics columns are readable, the browser context is not" \
  "$(as_role authenticated "select count(id) from public.meta_event_outbox" "$UA")/$(as_role authenticated "select count(ctx) from public.meta_event_outbox" "$UA" | grep -c 'permission denied')" "0/1"

echo "server events wait for consent"
q "insert into generation_jobs (workspace_id, user_id, status, tool_mode) values ('$W1', '$U1', 'completed', 'ecommerce_thumbnail')" >/dev/null
check "U1's generation: GenerationCompleted queued awaiting consent; NOT FirstGeneration (U1 had one before)" \
  "$(q "select string_agg(event_name || ':' || status || ':' || (custom_data->>'tool'), ',' order by event_name) from meta_event_outbox where user_id = '$U1'")" \
  "GenerationCompleted:awaiting_consent:thumbnail"
check "a pending / failed generation is never reported" \
  "$(q "insert into generation_jobs (workspace_id, user_id, status) values ('$W1', '$U1', 'failed'), ('$W1', '$U1', 'running') returning 1" | wc -l | tr -d ' ')/$(q "select count(*) from meta_event_outbox")" "1/1"
check "consent YES releases the waiting event and stores attribution" \
  "$(q "select public.meta_consent_apply('$TOKEN', '$C1', '$U1', true, true, '2026-12-05', 'banner', '{\"fbp\":\"fb.1.1.2\",\"fbc\":\"fb.1.1.abc\",\"ip\":\"203.0.113.9\",\"ua\":\"UA\",\"utm\":{\"utm_source\":\"facebook\"},\"landing\":\"/plany\"}'::jsonb, true)")/$(q "select status from meta_event_outbox where user_id = '$U1'")/$(q "select fbp || '|' || (utm->>'utm_source') from meta_attribution where user_id = '$U1'")/$(q "select count(*) from marketing_consent_log")" \
  "ok/pending/fb.1.1.2|facebook/1"

echo "first generation, exactly once"
q "insert into profiles values ('00000000-0000-0000-0000-000000000004', 'user', 'n@example.com')" >/dev/null
q "insert into workspaces (id, owner_id) values ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-000000000004')" >/dev/null
q "select public.meta_consent_apply('$TOKEN', gen_random_uuid(), '00000000-0000-0000-0000-000000000004', true, true, 'v', 'banner', null, false)" >/dev/null
J=$(q "insert into generation_jobs (workspace_id, user_id, status, tool_mode) values ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-000000000004', 'running', 'prompts') returning id")
q "update generation_jobs set status = 'completed' where id = '$J'" >/dev/null
q "update generation_jobs set status = 'completed' where id = '$J'" >/dev/null
q "insert into generation_jobs (workspace_id, user_id, status, tool_mode) values ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-000000000004', 'completed', 'generator')" >/dev/null
check "a new customer: FirstGeneration once (grovshot), GenerationCompleted per job, a repeated update adds nothing" \
  "$(q "select string_agg(event_name || ':' || (custom_data->>'tool'), ',' order by event_name, custom_data->>'tool') from meta_event_outbox where user_id = '00000000-0000-0000-0000-000000000004' and event_name <> 'CompleteRegistration'")" \
  "FirstGeneration:grovshot,GenerationCompleted:custom_prompt,GenerationCompleted:grovshot"
check "the new account's CompleteRegistration (created while ON) is queued with the stable id reg:<user>" \
  "$(q "select count(*) from meta_event_outbox where event_id = 'reg:00000000-0000-0000-0000-000000000004' and event_name = 'CompleteRegistration'")" "1"

echo "refusal and withdrawal"
q "select public.meta_consent_apply('$TOKEN', '$C2', '$U2', true, false, 'v', 'banner', '{\"fbp\":\"x\"}'::jsonb, true)" >/dev/null
q "insert into generation_jobs (workspace_id, user_id, status, tool_mode) values ('$W2', '$U2', 'completed', 'retouch')" >/dev/null
check "a refusing customer's generation queues NOTHING and no attribution is stored" \
  "$(q "select count(*) from meta_event_outbox where user_id = '$U2'")/$(q "select count(*) from meta_attribution where user_id = '$U2'")" "0/0"
q "select public.meta_relay_enqueue('$TOKEN', 'PageView', 'pv:anon-1', null, null, '$C1', '/plany', '{}'::jsonb, '{\"ip\":\"203.0.113.1\",\"ua\":\"UA\"}'::jsonb, true)" >/dev/null
q "select public.meta_consent_apply('$TOKEN', '$C1', '$U1', true, false, 'v', 'settings', null, true)" >/dev/null
check "withdrawal cancels the account's AND the browser's queued events, wipes their context, deletes attribution" \
  "$(q "select string_agg(distinct status, ',') from meta_event_outbox where user_id = '$U1' or consent_id = '$C1'")/$(q "select count(*) from meta_event_outbox where ctx is not null and consent_id = '$C1'")/$(q "select count(*) from meta_attribution where user_id = '$U1'")" \
  "cancelled/0/0"
q "select public.meta_consent_apply('$TOKEN', '$C1', '$U1', true, true, 'v', 'settings', '{\"fbp\":\"fb.1.9.9\",\"ua\":\"UA\",\"ip\":\"203.0.113.9\"}'::jsonb, true)" >/dev/null

echo "payments follow the money"
q "insert into payments (workspace_id, amount_cents, currency, status, provider, kind, plan_id, metadata, billing_period) values
  ('$W1', 1900, 'USD', 'succeeded', 'stripe', 'subscription', '$PLAN', '{\"billing_reason\":\"subscription_create\"}', 'monthly')" >/dev/null
check "first paid subscription: Purchase (value, currency, type, plan) + Subscribe once" \
  "$(q "select string_agg(event_name || ':' || (custom_data->>'value') || ':' || (custom_data->>'currency') || ':' || coalesce(custom_data->>'purchase_type', '-') || ':' || (custom_data->>'plan'), ',' order by event_name) from meta_event_outbox where workspace_id = '$W1' and event_name in ('Purchase','Subscribe')")" \
  "Purchase:19.00:USD:subscription_first:pro,Subscribe:19.00:USD:-:pro"
q "insert into payments (workspace_id, amount_cents, currency, status, provider, kind, plan_id, metadata, billing_period) values
  ('$W1', 1900, 'USD', 'succeeded', 'stripe', 'subscription', '$PLAN', '{\"billing_reason\":\"subscription_cycle\"}', 'monthly'),
  ('$W1', 500, 'USD', 'succeeded', 'stripe', 'custom_credits', null, '{}', null),
  ('$W1', 0, 'USD', 'succeeded', 'stripe', 'subscription', '$PLAN', '{\"billing_reason\":\"subscription_create\"}', 'monthly'),
  ('$W1', 900, 'USD', 'failed', 'stripe', 'custom_credits', null, '{}', null)" >/dev/null
# Stripe TEST MODE: paid through a test-mode Customer (stripe_customers.livemode = false).
q "insert into payments (workspace_id, amount_cents, currency, status, provider, kind, stripe_customer_id) values
  ('$W1', 900, 'USD', 'succeeded', 'stripe', 'custom_credits', 'cus_test2'),
  ('$W2', 900, 'USD', 'succeeded', 'stripe', 'custom_credits', null)" >/dev/null
check "renewal = Purchase/system_generated, top-up = Purchase/topup; free, failed and test-mode payments = nothing; no 2nd Subscribe" \
  "$(q "select string_agg(event_name || ':' || (custom_data->>'purchase_type') || ':' || action_source, ',' order by custom_data->>'purchase_type') from meta_event_outbox where workspace_id = '$W1' and event_name = 'Purchase'")/$(q "select count(*) from meta_event_outbox where event_name = 'Subscribe'")" \
  "Purchase:subscription_first:website,Purchase:subscription_renewal:system_generated,Purchase:topup:website/1"
as_role authenticated "update public.meta_config set events = '{\"PurchaseRenewal\": false}'" "$UA" >/dev/null
q "insert into payments (workspace_id, amount_cents, currency, status, provider, kind, plan_id, metadata) values ('$W1', 1900, 'USD', 'succeeded', 'stripe', 'subscription', '$PLAN', '{\"billing_reason\":\"subscription_cycle\"}')" >/dev/null
check "renewals switched off: the next renewal is not reported" \
  "$(q "select count(*) from meta_event_outbox where event_name = 'Purchase' and custom_data->>'purchase_type' = 'subscription_renewal'")" "1"
P=$(q "select id from payments where amount_cents = 500")
q "update payments set status = 'succeeded' where id = '$P'" >/dev/null
check "a status rewrite of an already-succeeded payment adds nothing" "$(q "select count(*) from meta_event_outbox where event_id = 'purchase:$P'")" "1"

echo "staff, internal workspaces, the trial"
q "insert into payments (workspace_id, amount_cents, currency, status, provider, kind, metadata) values ('$WA', 500, 'USD', 'succeeded', 'stripe', 'custom_credits', '{}')" >/dev/null
q "insert into profiles values ('$U3', 'user', 'c@example.com')" >/dev/null
q "insert into workspaces (id, owner_id) values ('$W3', '$U3')" >/dev/null
q "insert into stripe_customers values ('$W3', 'cus_live3', true)" >/dev/null
q "select public.meta_consent_apply('$TOKEN', gen_random_uuid(), '$U3', true, true, 'v', 'banner', null, false)" >/dev/null
q "insert into payments (workspace_id, amount_cents, currency, status, provider, kind, metadata) values ('$W3', 500, 'USD', 'succeeded', 'stripe', 'custom_credits', '{}')" >/dev/null
check "an admin's and an internal (test) workspace's payments are never reported" \
  "$(q "select count(*) from meta_event_outbox where workspace_id in ('$WA', '$W3') and event_name = 'Purchase'")" "0"
check "…nor an admin's browser events" \
  "$(q "select public.meta_relay_enqueue('$TOKEN', 'PageView', 'pv:admin', '$UA', null, gen_random_uuid(), '/', '{}', null, true)")" "excluded"
O=$(q "insert into welcome_bonus_offers (user_id, status, reward_amount) values ('$U1', 'PENDING', 10) returning id")
q "update welcome_bonus_offers set status = 'CLAIMED', credit_transaction_id = gen_random_uuid() where id = '$O'" >/dev/null
q "update welcome_bonus_offers set status = 'CLAIMED' where id = '$O'" >/dev/null
check "the 10 free credits granted: StartTrial once (value 0, credits 10)" \
  "$(q "select count(*) || ':' || max(custom_data->>'credits') || ':' || max(custom_data->>'value') from meta_event_outbox where event_name = 'StartTrial'")" "1:10:0"

echo "relay: browser events and the Pixel/CAPI dedup key"
check "a relayed PageView is queued once; the same event_id again is a duplicate" \
  "$(q "select public.meta_relay_enqueue('$TOKEN', 'PageView', 'pv:abc', null, null, gen_random_uuid(), '/', '{}', '{\"ip\":\"203.0.113.1\",\"ua\":\"UA\"}', true)")/$(q "select public.meta_relay_enqueue('$TOKEN', 'PageView', 'pv:abc', null, null, gen_random_uuid(), '/', '{}', null, true)")/$(q "select channel from meta_event_outbox where event_id = 'pv:abc'")" \
  "queued/duplicate/pixel+capi"
check "the relay refuses a server-only event name" \
  "$(q "select public.meta_relay_enqueue('$TOKEN', 'Purchase', 'pv:x', null, null, null, '/', '{}', null, true)")" "invalid_event"

echo "a fault in the module never fails the business write"
q "alter table meta_event_outbox add constraint meta_break check (event_name <> 'GenerationCompleted') not valid" >/dev/null
check "with the outbox refusing the row, the generation still commits" \
  "$(q "insert into generation_jobs (workspace_id, user_id, status, tool_mode) values ('$W1', '$U1', 'completed', 'retouch') returning status")" "completed"
q "alter table meta_event_outbox drop constraint meta_break" >/dev/null

echo "sending: claim, hashing, consent at send time, backoff, retention"
q "select public.meta_consent_apply('$TOKEN', '$C2', '$U2', true, false, 'v', 'banner', null, false)" >/dev/null
CL=$(q "select public.meta_outbox_claim('$TOKEN', 100)::text")
check "the claim carries the e-mail ONLY as SHA-256 of the trimmed, lower-cased address" \
  "$(echo "$CL" | grep -c "$(printf '%s' 'jan.kowalski@example.com' | sha256sum | cut -d' ' -f1)")/$(echo "$CL" | grep -ci 'kowalski')" "1/0"
check "the claim carries the Pixel id, no test code outside test mode, and only rows now 'sending'" \
  "$(q "select (public.meta_outbox_claim('$TOKEN', 100)->'config')::text")/$(q "select count(*) from meta_event_outbox where status = 'pending'")" \
  '{"pixel_id": "1234567890", "test_event_code": null}/0'
ID=$(q "select id from meta_event_outbox where event_id = 'pv:abc'")
ID2=$(q "select id from meta_event_outbox where event_name = 'StartTrial'")
q "select public.meta_outbox_done('$TOKEN', jsonb_build_array(jsonb_build_object('id', '$ID', 'ok', true), jsonb_build_object('id', '$ID2', 'ok', false, 'error', 'meta_190', 'retryable', true)))" >/dev/null
check "sent → context wiped + last success stamped; a retryable error → pending again later, safe code kept" \
  "$(q "select status || ':' || (ctx is null)::text from meta_event_outbox where id = '$ID'")/$(q "select (last_success_at is not null)::text || ':' || last_error from meta_config")/$(q "select status || ':' || (next_attempt_at > now())::text || ':' || last_error from meta_event_outbox where id = '$ID2'")" \
  "sent:true/true:meta_190/pending:true:meta_190"
q "update meta_event_outbox set created_at = now() - interval '8 days', status = 'awaiting_consent' where event_id = 'reg:00000000-0000-0000-0000-0000000000ee'" >/dev/null
q "insert into meta_event_outbox (event_id, event_name, status, created_at) values ('old:1', 'PageView', 'sent', now() - interval '15 days')" >/dev/null
q "select public.meta_maintain()" >/dev/null
check "housekeeping: unanswered consent expires after 7 days; rows older than 14 days are deleted" \
  "$(q "select count(*) from meta_event_outbox where event_id = 'old:1'")" "0"
check "test mode: the claim hands out the test code; the browser gets no Pixel" \
  "$(as_role authenticated "update public.meta_config set test_mode = true, test_event_code = 'TEST123' returning 1" "$UA" >/dev/null; q "select public.meta_outbox_claim('$TOKEN', 1)->'config'->>'test_event_code'")/$(as_role anon "select coalesce(public.meta_public_config()::text, 'null')")" "TEST123/null"
as_role authenticated "update public.meta_config set enabled = false" "$UA" >/dev/null
check "switched OFF again: the claim hands out nothing" "$(q "select jsonb_array_length(public.meta_outbox_claim('$TOKEN', 10)->'events')")" "0"

echo
if [ "$fails" -eq 0 ]; then echo "All Meta SQL tests passed."; else echo "$fails FAILED"; exit 1; fi
