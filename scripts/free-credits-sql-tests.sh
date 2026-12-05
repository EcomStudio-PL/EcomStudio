#!/usr/bin/env bash
#
# FREE CREDITS (0195) — PROVEN AGAINST A REAL POSTGRES.
#
# Registration = 0 credits (every method: they all pass the auth.users
# trigger), e-mail verification = 0, verified account + valid survey = the
# welcome bonus ONCE per account, Free = no monthly pool. The migration file is
# applied verbatim (twice: it must be re-runnable) on a minimal rehearsal of the
# PROD schema it lands on; the bonus is claimed AS the customer (auth.uid()),
# and the race is real: separate backends claiming at the same moment.
#
#   bash scripts/pg-harness-up.sh && bash scripts/free-credits-sql-tests.sh
set -euo pipefail
cd "$(dirname "$0")/.."

export PGHOST="${PGHOST:-/tmp/pgtest}" PGPORT="${PGPORT:-5433}" PGUSER="${PGUSER:-postgres}"
DB=freecredits_sqltest
if ! psql -d postgres -q -t -c 'select 1' >/dev/null 2>&1; then bash scripts/pg-harness-up.sh >&2; fi
psql -d postgres -q -c "drop database if exists $DB" >/dev/null
psql -d postgres -q -c "create database $DB" >/dev/null
trap '[ "${KEEP_DB:-}" = 1 ] || psql -d postgres -q -c "drop database if exists '"$DB"'" >/dev/null 2>&1' EXIT
PSQL=(psql -d "$DB" -q -v ON_ERROR_STOP=1 -t -A)
q() { "${PSQL[@]}" -c "$1"; }
as_user() { "${PSQL[@]}" -c "set request.jwt.claim.sub = '$1'; $2"; }

PASS=0; FAIL=0
check() { if [ "$2" = "$3" ]; then PASS=$((PASS+1)); echo "  ✓ $1"; else FAIL=$((FAIL+1)); echo "  ✗ $1 — got [$2], want [$3]"; fi; }

"${PSQL[@]}" >/dev/null <<'SQL'
set client_min_messages = warning;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
  raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as
  $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
create type public.credit_tx_type as enum ('subscription','topup','generation','refund','bonus','admin_adjustment','expiration');
create table public.app_settings (key text primary key, value jsonb not null default '{}'::jsonb, updated_at timestamptz default now());
create table public.profiles (id uuid primary key, email text, full_name text, first_name text, last_name text, phone text,
  acquisition_source text, acquisition_source_other text, company_account boolean, company_name text, tax_id text,
  company_street text, company_postal_code text, company_city text, company_country text,
  marketing_consent boolean, marketing_consent_at timestamptz, accepted_terms_at timestamptz, accepted_privacy_at timestamptz,
  blocked boolean default false, role text default 'user');
create table public.user_preferences (user_id uuid primary key, locale text);
create table public.workspaces (id uuid primary key default gen_random_uuid(), name text, owner_id uuid, created_at timestamptz default clock_timestamp());
create table public.workspace_members (workspace_id uuid, user_id uuid, role text, created_at timestamptz default clock_timestamp());
create table public.credit_wallets (id uuid primary key default gen_random_uuid(), workspace_id uuid unique, balance numeric(14,2) not null default 0);
create table public.credit_transactions (id uuid primary key default gen_random_uuid(), wallet_id uuid, amount numeric(14,2),
  type public.credit_tx_type, description text, reference_id uuid, metadata jsonb, created_by uuid, created_at timestamptz default now());
create table public.subscription_plans (id uuid primary key default gen_random_uuid(), slug text unique, monthly_credits int, price_cents int);
create table public.welcome_bonus_offers (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id),
  campaign_version int not null default 1, reward_amount int not null check (reward_amount > 0), status text not null default 'ELIGIBLE',
  eligible_at timestamptz not null, expires_at timestamptz not null, claimed_at timestamptz, credit_transaction_id uuid,
  constraint welcome_bonus_one_per_campaign unique (user_id, campaign_version));
create table public.onboarding_survey_responses (user_id uuid, offer_id uuid, question_key text, answer text[],
  primary key (user_id, question_key));
create function public.platform_signup_open() returns boolean language sql as $f$ select true $f$;
-- The ledger entry point (the only writer of balances), reduced to what it does here.
create function public.apply_credit_transaction(p_wallet uuid, p_amount numeric, p_type public.credit_tx_type, p_desc text,
  p_ref uuid, p_meta jsonb, p_by uuid) returns uuid language plpgsql as $f$
declare v uuid;
begin
  update public.credit_wallets set balance = balance + p_amount where id = p_wallet;
  insert into public.credit_transactions (wallet_id, amount, type, description, reference_id, metadata, created_by)
  values (p_wallet, p_amount, p_type, p_desc, p_ref, p_meta, p_by) returning id into v;
  return v;
end $f$;
-- PROD as it was: 25 at birth, the bonus at 10, Free with a "monthly" 10.
create function public.get_welcome_credits() returns integer language sql stable as
  $f$ select coalesce((select (value->>'welcome_credits')::int from public.app_settings where key = 'user_defaults'), 25) $f$;
insert into public.app_settings (key, value) values
  ('user_defaults', '{"default_plan":"free","welcome_credits":25}'),
  ('welcome_bonus', '{"active":true,"amount":10,"hours":72,"campaign_version":1}'),
  ('welcome_bonus_content', '{"questions":[{"key":"acquisition_source","enabled":true,"required":true},{"key":"sales_channels","enabled":true,"required":false},{"key":"old_q","enabled":false,"required":true}]}');
insert into public.subscription_plans (slug, monthly_credits, price_cents) values ('free', 10, 0), ('pro', 300, 2900);
create function public.handle_new_user() returns trigger language plpgsql security definer as $f$ begin return new; end $f$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();
SQL

for i in 1 2; do "${PSQL[@]}" -f supabase/migrations/0195_free_credits_single_bonus.sql >/dev/null; done
echo "0195 applied twice"

U1=00000000-0000-0000-0000-0000000000a1   # e-mail signup
U2=00000000-0000-0000-0000-0000000000a2   # Google (verified at birth)
U3=00000000-0000-0000-0000-0000000000a3   # race
bal() { q "select coalesce(sum(w.balance),0)::int from credit_wallets w join workspaces s on s.id = w.workspace_id where s.owner_id = '$1'"; }
txs() { q "select count(*) from credit_transactions t join credit_wallets w on w.id = t.wallet_id join workspaces s on s.id = w.workspace_id where s.owner_id = '$1' and t.amount > 0"; }
claim() { as_user "$1" "select public.claim_welcome_bonus('$2'::jsonb)->>'${3:-ok}'"; }
OK_ANS='{"acquisition_source":["google"],"sales_channels":["allegro"]}'

echo "registration"
q "insert into auth.users (id, email, raw_user_meta_data) values ('$U1', 'a@example.com', '{\"full_name\":\"A\"}')"
q "insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values ('$U2', 'g@example.com', now(), '{\"full_name\":\"G\",\"provider\":\"google\"}')"
check "new e-mail account: wallet 0, no transaction" "$(bal $U1)/$(txs $U1)" "0/0"
check "new Google account (verified at birth): wallet 0" "$(bal $U2)/$(txs $U2)" "0/0"
as_user "$U1" "select public.bootstrap_current_user()" >/dev/null
check "recovery bootstrap grants nothing either" "$(bal $U1)/$(txs $U1)" "0/0"
check "user_defaults.welcome_credits now says 0" "$(q "select value->>'welcome_credits' from app_settings where key='user_defaults'")" "0"
check "get_welcome_credits() = the survey bonus (10)" "$(q "select public.get_welcome_credits()")" "10"

echo "verification and survey"
check "unverified: no offer can be opened" "$(as_user $U1 "do \$\$ begin perform public.ensure_welcome_bonus_offer('$U1', 0, 0); exception when others then raise notice '%', sqlerrm; end \$\$; select count(*) from welcome_bonus_offers where user_id = '$U1'" 2>&1 | tail -1)" "0"
check "unverified: claim refused" "$(claim $U1 "$OK_ANS" error)" "not_verified"
q "update auth.users set email_confirmed_at = now() where id = '$U1'"
check "verification alone: still 0" "$(bal $U1)" "0"
as_user "$U1" "select public.ensure_welcome_bonus_offer('$U1', 999, 1)" >/dev/null
check "the offer carries the configured amount (10), not the caller's 999" "$(q "select reward_amount from welcome_bonus_offers where user_id = '$U1'")" "10"
check "required answer missing: refused" "$(claim $U1 '{"sales_channels":["allegro"]}' error)" "missing_answer"
check "empty answer to a required question: refused" "$(claim $U1 '{"acquisition_source":[]}' error)" "missing_answer"
check "…and nothing granted" "$(bal $U1)" "0"
check "valid survey: granted" "$(claim $U1 "$OK_ANS")" "true"
check "balance after the survey = 10" "$(bal $U1)/$(txs $U1)" "10/1"
check "survey answers stored" "$(q "select count(*) from onboarding_survey_responses where user_id = '$U1'")" "2"
check "second survey submit: already_claimed" "$(claim $U1 "$OK_ANS" error)" "already_claimed"
check "…balance still 10" "$(bal $U1)/$(txs $U1)" "10/1"

echo "once per account"
q "update app_settings set value = jsonb_set(value, '{campaign_version}', '2') where key = 'welcome_bonus'"
as_user "$U1" "select public.ensure_welcome_bonus_offer('$U1', 10, 72)" >/dev/null
check "a new campaign version opens no second offer" "$(q "select count(*) from welcome_bonus_offers where user_id = '$U1'")" "1"
q "insert into welcome_bonus_offers (user_id, campaign_version, reward_amount, eligible_at, expires_at) values ('$U1', 3, 10, now(), now() + interval '1 day')"
check "even a stray second offer row cannot be claimed" "$(claim $U1 "$OK_ANS" error)" "already_claimed"
q "insert into workspaces (name, owner_id) values ('second', '$U1') returning id" > /tmp/ws2.$$
q "insert into credit_wallets (workspace_id) values ('$(cat /tmp/ws2.$$)')"; rm -f /tmp/ws2.$$
check "a second workspace does not reopen it" "$(claim $U1 "$OK_ANS" error)/$(bal $U1)" "already_claimed/10"
q "update app_settings set value = jsonb_set(value, '{campaign_version}', '1') where key = 'welcome_bonus'"

echo "parallel claims"
q "insert into auth.users (id, email, email_confirmed_at) values ('$U3', 'r@example.com', now())"
as_user "$U3" "select public.ensure_welcome_bonus_offer('$U3', 10, 72)" >/dev/null
for n in 1 2 3 4 5 6 7 8; do
  ( "${PSQL[@]}" -c "set request.jwt.claim.sub = '$U3'; select public.claim_welcome_bonus('$OK_ANS'::jsonb)->>'ok'" >/dev/null 2>&1 & )
done
sleep 3
check "8 simultaneous claims: exactly one +10" "$(bal $U3)/$(txs $U3)" "10/1"

echo "Google account, plan Free"
as_user "$U2" "select public.ensure_welcome_bonus_offer('$U2', 10, 72)" >/dev/null
check "Google account: survey → 10" "$(claim $U2 "$OK_ANS")/$(bal $U2)" "true/10"
check "plan Free: monthly_credits 0" "$(q "select monthly_credits from subscription_plans where slug = 'free'")" "0"
check "paid plans untouched" "$(q "select monthly_credits from subscription_plans where slug = 'pro'")" "300"
check "no function grants credits from a plan's monthly_credits (Free has no pool to grant)" \
  "$(q "select count(*) from pg_proc where pronamespace = 'public'::regnamespace and prosrc ilike '%monthly_credits%'")" "0"
check "no free grant source left but the survey bonus" \
  "$(q "select count(*) from credit_transactions where metadata->>'source' in ('signup','bootstrap_recovery')")" "0"

echo
echo "free credits SQL: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
