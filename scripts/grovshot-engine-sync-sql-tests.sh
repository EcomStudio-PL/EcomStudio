#!/usr/bin/env bash
#
# V4.06 A — GROVSHOT ENGINE SYNC (0196), PROVEN AGAINST A REAL POSTGRES.
#
# 0187 (releases, pick, publish) and 0196 are loaded VERBATIM on the shape of
# the tables they touch, seeded with PROD's diagnosed state (10.12.2026):
# release v1 production with reference_mode exact_admin, the live settings
# equal to it, flag grovshot_engine_v2 = {admin}. Every check runs as the
# role that would really run it (a customer, an admin, no token) — never only
# as postgres. Each refusal case starts from a fresh database.
#
# Local harness only, its own database, removed on exit (KEEP_DB=1 keeps it).
#
#   bash scripts/pg-harness-up.sh && npm run test:grovshot-sync:sql
set -euo pipefail

PGSOCK="${PGSOCK:-/tmp/pgtest}"
PGPORT="${PGPORT:-5433}"
DB="${GSSYNC_DB:-grovshot_sync_sqltest}"
PSQL0=(psql -h "$PGSOCK" -p "$PGPORT" -U postgres -v ON_ERROR_STOP=1 -X -q -t -A)
PSQL=("${PSQL0[@]}" -d "$DB")

if ! "${PSQL0[@]}" -d postgres -c 'select 1' >/dev/null 2>&1; then
  echo "grovshot-sync-sql: no harness on $PGSOCK:$PGPORT — run: bash scripts/pg-harness-up.sh" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M="$ROOT/supabase/migrations"
F0187="$M/0187_grovshot_versions_failed_shots.sql"
F0196="$M/0196_grovshot_engine_sync_customers.sql"
for f in "$F0187" "$F0196"; do [ -f "$f" ] || { echo "grovshot-sync-sql: $f not found" >&2; exit 2; }; done
extract() { # file, function name, end marker regex
  awk -v start="^create (or replace )?function public[.]$2[(]" -v stop="$3" \
    '$0 ~ start {on=1} on {print} on && $0 ~ stop {exit}' "$1"
}
IS_ADMIN=$(extract "$M/0002_functions_and_triggers.sql" is_admin '^[$][$];')
IS_MEMBER=$(extract "$M/0002_functions_and_triggers.sql" is_workspace_member '^[$][$];')
SERVER_CALL_OK=$(extract "$M/0077_server_only_rpcs.sql" server_call_ok '^end [$][$];')
STAGE=$(extract "$M/0162_grovshot_engine_v2.sql" grovshot_stage '^[$][$];')
NOTES=$(extract "$M/0162_grovshot_engine_v2.sql" grovshot_notes '^[$][$];')
for v in IS_ADMIN IS_MEMBER SERVER_CALL_OK STAGE NOTES; do
  [ -n "${!v}" ] || { echo "grovshot-sync-sql: could not extract $v" >&2; exit 2; }
done

cleanup() { [ "${KEEP_DB:-0}" = "1" ] || "${PSQL0[@]}" -d postgres -c "drop database if exists $DB with (force)" >/dev/null 2>&1 || true; }
trap cleanup EXIT

fails=0
check() { if [ "$2" = "$3" ]; then echo "  ✓ $1"; else echo "  ✗ $1 — got [$2], expected [$3]"; fails=$((fails+1)); fi; }
q() { "${PSQL[@]}" -c "$1"; }
as_user() {
  local out
  out=$("${PSQL[@]}" -c "set role authenticated; select set_config('request.jwt.claim.sub', '$1', false); $2" 2>&1 || true)
  if echo "$out" | grep -q 'ERROR:'; then echo "$out" | sed -n 's/^.*ERROR:  //p' | head -1
  else echo "$out" | grep -v '^$' | tail -1; fi
}
as_anon() {
  local out
  out=$("${PSQL[@]}" -c "set role anon; $1" 2>&1 || true)
  if echo "$out" | grep -q 'ERROR:'; then echo "$out" | sed -n 's/^.*ERROR:  //p' | head -1
  else echo "$out" | grep -v '^$' | tail -1; fi
}
apply0196() { PGOPTIONS="-c client_min_messages=warning" "${PSQL[@]}" -f "$F0196" 2>&1 >/dev/null | sed -n 's/^.*ERROR:  //p' | head -1; }
TOKEN='the-right-dispatch-token'

U1=00000000-0000-0000-0000-000000000001   # customer A (W1)
U2=00000000-0000-0000-0000-000000000002   # customer B (W2)
U3=00000000-0000-0000-0000-000000000003   # workspace owner, not an admin (W3)
UA=00000000-0000-0000-0000-00000000000a   # admin (W4)
W1=20000000-0000-0000-0000-000000000001
W2=20000000-0000-0000-0000-000000000002
W3=20000000-0000-0000-0000-000000000003
W4=20000000-0000-0000-0000-000000000004
K5=50000000-0000-0000-0000-000000000005   # the active knowledge version (PROD: v5, b7e4ee80…)
K6=50000000-0000-0000-0000-000000000006   # a newer, inactive one
R1=30000000-0000-0000-0000-000000000001   # an admin's order pinned to v1, still running
R2=30000000-0000-0000-0000-000000000002   # a customer's finished V1-era order (history)

SETTINGS='{"limits":{"text_concurrency":5,"image_concurrency":2},"models":{"card":{"model":"claude-opus-5-5","effort":"medium","provider":"anthropic"},"plan":{"model":"claude-opus-5-5","effort":"medium","provider":"anthropic"},"prompt":{"model":"claude-opus-5-5","effort":"medium","provider":"anthropic"}},"prompt":{"variant":"b","references":"exact_admin"},"scenarios":{"lifestyle":true,"reklamowa":false},"diagnostics":{"retention_days":30,"experiment_daily_budget_usd":2},"text_budget_usd":3.0,"description_min_chars":80}'

# A fresh database in PROD's diagnosed state (0187 applied, v1 seeded from it).
setup() {
  PGOPTIONS="-c client_min_messages=warning" "${PSQL0[@]}" -d postgres -c "drop database if exists $DB with (force)" >/dev/null
  "${PSQL0[@]}" -d postgres -c "create database $DB" >/dev/null
  "${PSQL[@]}" >/dev/null <<SQL
set client_min_messages = warning;
create schema auth; create schema extensions; create schema vault;
create extension if not exists pgcrypto with schema extensions;
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end \$\$;
grant usage on schema public, auth, extensions to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  \$f\$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid \$f\$;
create table public.app_settings (key text primary key, value jsonb not null default '{}'::jsonb);
insert into public.app_settings values
  ('notifications', jsonb_build_object('dispatch_hash', encode(extensions.digest('$TOKEN', 'sha256'), 'hex'))),
  ('grovshot_shot', '$SETTINGS');
create table public.profiles (id uuid primary key, email text not null default 'x@example.test', full_name text, role text not null default 'user');
create table public.workspaces (id uuid primary key);
create table public.workspace_members (workspace_id uuid not null, user_id uuid not null, role text not null default 'owner');
$IS_ADMIN
$IS_MEMBER
$SERVER_CALL_OK
$STAGE
$NOTES
create table public.knowledge_versions (id uuid primary key, tool_key text not null, version integer not null, active boolean not null default false,
  content_sha256 text, parsed jsonb);
create table public.activity (action text, actor uuid, metadata jsonb);
create function public.log_activity(p_workspace_id uuid, p_action text, p_entity_type text default null, p_entity_id uuid default null,
  p_metadata jsonb default '{}'::jsonb, p_on_behalf_of uuid default null) returns void language plpgsql security definer set search_path = public as
  \$f\$ begin if auth.uid() is null then raise exception 'unauthenticated'; end if; insert into public.activity values (p_action, auth.uid(), p_metadata); end \$f\$;
create table public.ai_engine_runs (
  id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(),
  tool_key text not null default 'prompts', workspace_id uuid, user_id uuid, status text not null, error text, run_kind text not null,
  engine_version text, input jsonb not null default '{}'::jsonb, outputs jsonb not null default '[]'::jsonb,
  progress jsonb not null default '{}'::jsonb, expected_outputs integer, credits numeric(14,2) default 0,
  locked_until timestamptz, lease_owner text, updated_at timestamptz not null default now(), finished_at timestamptz);
create table public.ai_engine_step_runs (id uuid primary key default gen_random_uuid(), run_id uuid not null, "position" smallint not null,
  item_index smallint not null, status text not null, error_code text, output jsonb not null default '{}'::jsonb);
create view vault.decrypted_secrets as select null::text as name, null::text as decrypted_secret where false;
create table public.feature_flags (id uuid primary key default gen_random_uuid(), flag text unique not null, enabled boolean not null default false,
  plans text[], roles text[], rollout_percent integer, description text, created_at timestamptz not null default now());
alter table public.feature_flags enable row level security;
-- PROD's policies on feature_flags, verbatim (pg_policies, 10.12.2026).
create policy flags_admin_write on public.feature_flags for all using (is_admin()) with check (is_admin());
create policy flags_read on public.feature_flags for select using (true);
insert into public.feature_flags (flag, enabled, plans, roles, rollout_percent, description)
  values ('grovshot_engine_v2', true, null, array['admin'], 100, 'GrovShot Lifestyle Engine V2.');
insert into public.profiles (id, role) values ('$U1', 'user'), ('$U2', 'user'), ('$U3', 'user'), ('$UA', 'admin');
insert into public.workspaces values ('$W1'), ('$W2'), ('$W3'), ('$W4');
insert into public.workspace_members (workspace_id, user_id) values ('$W1', '$U1'), ('$W2', '$U2'), ('$W3', '$U3'), ('$W4', '$UA');
insert into public.knowledge_versions values
  ('$K5', 'grovshot_shot', 5, true, 'b7e4ee809d1f9105be8f777b7240754e40f02a27a6c444c3e5305de214b540f1', '{}'),
  ('$K6', 'grovshot_shot', 6, false, repeat('c', 64), '{}');
SQL
  PGOPTIONS="-c client_min_messages=warning" "${PSQL[@]}" -f "$F0187" >/dev/null
  V1=$(q "select id from public.grovshot_engine_versions where number = 1")
  q "insert into public.ai_engine_runs (id, workspace_id, user_id, status, run_kind, engine_version, input) values
     ('$R1', '$W4', '$UA', 'running', 'grovshot', 'grovshot-lifestyle-1.1',
       jsonb_build_object('pipeline','lifestyle','reference_mode','exact','prompt_variant','b','release', jsonb_build_object('id','$V1','number',1))),
     ('$R2', '$W1', '$U1', 'ok', 'grovshot', 'grovshot-lifestyle-1.1', '{\"pipeline\":\"lifestyle\",\"reference_mode\":\"auto\"}')" >/dev/null
}
state() { q "select string_agg(number||':'||status||':'||reference_mode, ',' order by number) from public.grovshot_engine_versions"; }
flagroles() { q "select coalesce(array_to_string(roles, ','), '*') from public.feature_flags where flag = 'grovshot_engine_v2'"; }
liverefs() { q "select value->'prompt'->>'references' from public.app_settings where key = 'grovshot_shot'"; }
pick() { as_user "$1" "select (public.grovshot_engine_version_pick('$TOKEN')->>'number')||':'||(public.grovshot_engine_version_pick('$TOKEN')->>'reference_mode')"; }

echo "— A. PROD's diagnosed state (before 0196)"
setup
check "A1 v1 production, exact_admin (seeded by 0187 from the live settings)" "$(state)" "1:production:exact_admin"
check "A2 flag = admins only" "$(flagroles)" "admin"
check "A3 a customer and an admin pick the SAME release v1 (the difference is reference_mode exact_admin)" "$(pick "$U1")/$(pick "$UA")" "1:exact_admin/1:exact_admin"
ROWS_BEFORE=$(q "select md5(string_agg(r::text, '|' order by r.id)) from public.ai_engine_runs r")

echo "— B. apply 0196"
check "B1 0196 applies" "$(apply0196)" ""
check "B2 v1 archived (kept), v2 production with exact references" "$(state)" "1:archived:exact_admin,2:production:exact"
check "B3 v2 = v1 except prompt.references: same engine_impl, knowledge id+sha, models, variant, compat" \
  "$(q "select (a.engine_impl = b.engine_impl)::text||(a.kb_version_id = b.kb_version_id)::text||(a.kb_sha256 = b.kb_sha256)::text
            ||(a.models = b.models)::text||(a.prompt_variant = b.prompt_variant)::text||(a.compat = b.compat)::text
            ||((a.settings #- '{prompt,references}') = (b.settings #- '{prompt,references}'))::text||(b.settings->'prompt'->>'references')
          from public.grovshot_engine_versions a, public.grovshot_engine_versions b where a.number = 1 and b.number = 2")" \
  "truetruetruetruetruetruetrueexact"
check "B4 v2's config digest is 0187's canonical digest of what it runs on" \
  "$(q "select (config_sha256 = public.grovshot_engine_config_sha(engine_impl, settings, kb_sha256, models))::text from public.grovshot_engine_versions where number = 2")" "true"
check "B5 v2 differs from v1's digest (a new release, never an edit of v1)" \
  "$(q "select count(distinct config_sha256) from public.grovshot_engine_versions")" "2"
check "B6 the live setting is exact and equals the published snapshot (a later 'Utwórz wersję' starts from it)" \
  "$(liverefs)/$(q "select ((select value from public.app_settings where key='grovshot_shot') = settings)::text from public.grovshot_engine_versions where number = 2")" "exact/true"
check "B7 flag: everyone (no roles), still enabled, no plan filter, 100 %" \
  "$(flagroles)/$(q "select enabled::text||'/'||coalesce(array_to_string(plans, ','), '-')||'/'||rollout_percent from public.feature_flags where flag = 'grovshot_engine_v2'")" "*/true/-/100"
check "B8 events: v2 created + published from v1 (notes name 0196)" \
  "$(q "select string_agg(e.action, ',' order by e.action) from public.grovshot_engine_version_events e join public.grovshot_engine_versions v on v.id = e.version_id where v.number = 2 and e.note like '%0196%' and e.from_version_id = (select id from public.grovshot_engine_versions where number = 1)")" "created,published"
check "B9 no order changed (an admin's running order keeps its v1 pin; a customer's history untouched)" \
  "$(q "select md5(string_agg(r::text, '|' order by r.id)) from public.ai_engine_runs r")" "$ROWS_BEFORE"

echo "— C. who gets what (as each role)"
check "C1 customer A picks v2 with exact references" "$(pick "$U1")" "2:exact"
check "C2 customer B picks the same" "$(pick "$U2")" "2:exact"
check "C3 a workspace owner who is not an admin picks the same" "$(pick "$U3")" "2:exact"
check "C4 the admin picks the same (no test release set)" "$(pick "$UA")" "2:exact"
check "C5 pick without the server token: forbidden (a browser cannot ask for a release)" "$(as_user "$U1" "select public.grovshot_engine_version_pick('wrong')")" "forbidden"
check "C6 a guest (anon) cannot pick" "$(as_anon "select public.grovshot_engine_version_pick('wrong')")" "forbidden"
check "C7 a customer reads no release rows" "$(as_user "$U1" "select count(*) from public.grovshot_engine_versions")" "0"
check "C8 a customer cannot publish a release" "$(as_user "$U1" "select public.grovshot_engine_version_set('$V1', 'publish', 1, null)")" "forbidden"
check "C9 a customer cannot write a release row" \
  "$(as_user "$U1" "update public.grovshot_engine_versions set status = 'test' where number = 2" | grep -o 'permission denied' | head -1)" "permission denied"
check "C10 a customer cannot change the flag (RLS: admin only)" \
  "$(as_user "$U1" "with u as (update public.feature_flags set roles = array['admin'] where flag = 'grovshot_engine_v2' returning 1) select count(*) from u")/$(flagroles)" "0/*"
check "C11 a customer cannot create a release (would snapshot a draft)" \
  "$(as_user "$U1" "select public.grovshot_engine_version_create('{\"name\":\"x\",\"engine_impl\":\"grovshot-lifestyle-1.1\",\"image_model\":\"gemini-3-pro-image\"}')")" "forbidden"
check "C12 an admin's TEST release never reaches a customer" \
  "$(as_user "$UA" "select public.grovshot_engine_version_create('{\"name\":\"t\",\"engine_impl\":\"grovshot-lifestyle-1.1\",\"image_model\":\"gemini-3-pro-image\"}')->>'number'" >/dev/null; pick "$U1")/$(pick "$UA" | cut -d: -f1)" "2:exact/3"
as_user "$UA" "select public.grovshot_engine_version_set((select id from public.grovshot_engine_versions where number = 3), 'archive', null, 'test cleanup')" >/dev/null

echo "— D. re-run and rollback"
EVENTS=$(q "select count(*) from public.grovshot_engine_version_events")
check "D1 re-running 0196 changes nothing" "$(apply0196)/$(state)/$(flagroles)/$(q "select count(*) from public.grovshot_engine_version_events")" "/1:archived:exact_admin,2:production:exact,3:archived:exact/*/$EVENTS"
check "D2 rollback = publish v1 (typed number) as an admin" \
  "$(as_user "$UA" "select public.grovshot_engine_version_set('$V1', 'publish', 1, 'rollback V4.06')->>'action'")" "rolled_back"
check "D3 after rollback customers pick v1 (exact_admin again); v2 kept archived" "$(pick "$U1")/$(state | cut -d, -f2)" "1:exact_admin/2:archived:exact"
q "update public.feature_flags set roles = array['admin'] where flag = 'grovshot_engine_v2'" >/dev/null
check "D4 flag rollback restores admins-only" "$(flagroles)" "admin"

echo "— E. refusals (fresh database each): nothing changes unless it is the diagnosed state"
setup
q "update public.app_settings set value = jsonb_set(value, '{text_budget_usd}', '4') where key = 'grovshot_shot'" >/dev/null
check "E1 live settings drifted from v1: refused, nothing changed" \
  "$(apply0196 | grep -o 'live GrovShot settings differ' )/$(state)/$(liverefs)/$(flagroles)" "live GrovShot settings differ/1:production:exact_admin/exact_admin/admin"
setup
q "update public.knowledge_versions set active = (id = '$K6') where tool_key = 'grovshot_shot'" >/dev/null
check "E2 another knowledge version active: refused, nothing changed (the setting update rolls back too)" \
  "$(apply0196 | grep -o 'is not production release' )/$(state)/$(liverefs)/$(flagroles)" "is not production release/1:production:exact_admin/exact_admin/admin"
setup
q "update public.feature_flags set roles = array['admin','user'] where flag = 'grovshot_engine_v2'" >/dev/null
check "E3 a flag an admin already changed is left as it is; the release is still synced" \
  "$(apply0196)/$(state)/$(q "select array_to_string(roles, ',') from public.feature_flags where flag = 'grovshot_engine_v2'")" "/1:archived:exact_admin,2:production:exact/admin,user"
setup
q "update public.feature_flags set enabled = false where flag = 'grovshot_engine_v2'" >/dev/null
check "E4 a switched-off flag is never switched on by 0196" \
  "$(apply0196)/$(q "select enabled::text||'/'||array_to_string(roles, ',') from public.feature_flags where flag = 'grovshot_engine_v2'")" "/false/admin"

if [ "$fails" -eq 0 ]; then echo "grovshot-sync-sql: all checks passed"; else echo "grovshot-sync-sql: $fails check(s) FAILED"; exit 1; fi
