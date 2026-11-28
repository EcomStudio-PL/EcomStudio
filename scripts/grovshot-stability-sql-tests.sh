#!/usr/bin/env bash
#
# GROVSHOT — FINAL STABILITY & VERSION CONTROL (0187), PROVEN AGAINST A REAL POSTGRES.
#
# 0187 is loaded VERBATIM (twice: it must re-run cleanly) on the shape of the
# tables it touches; the helpers come from the migrations that ship them
# (is_admin / is_workspace_member 0002, server_call_ok 0077, grovshot_stage /
# grovshot_notes 0162). Each fix also runs against the code it replaces (the
# 0162 shot states, the 0163 tick) to show the test sees the bug.
#
# Local harness only, its own database, removed on exit (KEEP_DB=1 keeps it).
#
#   bash scripts/pg-harness-up.sh && npm run test:grovshot-stability:sql
set -euo pipefail

PGSOCK="${PGSOCK:-/tmp/pgtest}"
PGPORT="${PGPORT:-5433}"
DB="${GSSTAB_DB:-grovshot_stability_sqltest}"
PSQL0=(psql -h "$PGSOCK" -p "$PGPORT" -U postgres -v ON_ERROR_STOP=1 -X -q -t -A)
PSQL=("${PSQL0[@]}" -d "$DB")

if ! "${PSQL0[@]}" -d postgres -c 'select 1' >/dev/null 2>&1; then
  echo "grovshot-stability-sql: no harness on $PGSOCK:$PGPORT — run: bash scripts/pg-harness-up.sh" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M="$ROOT/supabase/migrations"
F="$M/0187_grovshot_versions_failed_shots.sql"
[ -f "$F" ] || { echo "grovshot-stability-sql: $F not found" >&2; exit 2; }
extract() { # file, function name, end marker regex
  awk -v start="^create (or replace )?function public[.]$2[(]" -v stop="$3" \
    '$0 ~ start {on=1} on {print} on && $0 ~ stop {exit}' "$1"
}
IS_ADMIN=$(extract "$M/0002_functions_and_triggers.sql" is_admin '^[$][$];')
IS_MEMBER=$(extract "$M/0002_functions_and_triggers.sql" is_workspace_member '^[$][$];')
SERVER_CALL_OK=$(extract "$M/0077_server_only_rpcs.sql" server_call_ok '^end [$][$];')
STAGE=$(extract "$M/0162_grovshot_engine_v2.sql" grovshot_stage '^[$][$];')
NOTES=$(extract "$M/0162_grovshot_engine_v2.sql" grovshot_notes '^[$][$];')
OLD_STATES=$(extract "$M/0162_grovshot_engine_v2.sql" grovshot_shot_states '^[$][$];')
OLD_TICK=$(extract "$M/0163_grovshot_v2_worker.sql" grovshot_worker_tick '^end [$][$];')
for v in IS_ADMIN IS_MEMBER SERVER_CALL_OK STAGE NOTES OLD_STATES OLD_TICK; do
  [ -n "${!v}" ] || { echo "grovshot-stability-sql: could not extract $v" >&2; exit 2; }
done

cleanup() { [ "${KEEP_DB:-0}" = "1" ] || "${PSQL0[@]}" -d postgres -c "drop database if exists $DB with (force)" >/dev/null 2>&1 || true; }
trap cleanup EXIT
PGOPTIONS="-c client_min_messages=warning" "${PSQL0[@]}" -d postgres -c "drop database if exists $DB with (force)" >/dev/null
"${PSQL0[@]}" -d postgres -c "create database $DB" >/dev/null

fails=0
check() { if [ "$2" = "$3" ]; then echo "  ✓ $1"; else echo "  ✗ $1 — got [$2], expected [$3]"; fails=$((fails+1)); fi; }
q() { "${PSQL[@]}" -c "$1"; }
# As a signed-in member (the JWT sub), optionally with the server token: the error text or the value.
as_user() {
  local out
  out=$("${PSQL[@]}" -c "set role authenticated; select set_config('request.jwt.claim.sub', '$1', false); $2" 2>&1 || true)
  if echo "$out" | grep -q 'ERROR:'; then echo "$out" | sed -n 's/^.*ERROR:  //p' | head -1
  else echo "$out" | grep -v '^$' | tail -1; fi
}
TOKEN='the-right-dispatch-token'

U1=00000000-0000-0000-0000-000000000001   # customer (W1)
U2=00000000-0000-0000-0000-000000000002   # another customer (W2)
U3=00000000-0000-0000-0000-000000000003   # U1's teammate (W1)
UA=00000000-0000-0000-0000-00000000000a   # admin (W2)
W1=20000000-0000-0000-0000-000000000001
W2=20000000-0000-0000-0000-000000000002
K5=50000000-0000-0000-0000-000000000005   # the active knowledge version
K6=50000000-0000-0000-0000-000000000006   # a newer draft
RA=30000000-0000-0000-0000-00000000000a   # incident A shape: 1/5, four blocked before any call
RB=30000000-0000-0000-0000-00000000000b   # incident B shape: 4/5, the fifth with a prompt that failed at Google
RC=30000000-0000-0000-0000-00000000000c   # charged then refunded shot
RD=30000000-0000-0000-0000-00000000000d   # ended before a plan (analysis_unavailable)
RE=30000000-0000-0000-0000-00000000000e   # open 27 h, no lease, 1 delivered of 3 → expired
RF=30000000-0000-0000-0000-00000000000f   # open 27 h, a charge in flight → never closed by the sweep
RG=30000000-0000-0000-0000-000000000010   # open 27 h, a live lease → untouched
RH=30000000-0000-0000-0000-000000000011   # open 1 h → untouched
RX=30000000-0000-0000-0000-000000000012   # U2's order (another customer)
RR1=31000000-0000-0000-0000-000000000001  # a retry of RB shot 5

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
  ('grovshot_shot', '{"limits":{"text_concurrency":5,"image_concurrency":2},"models":{"card":{"model":"claude-opus-5-5","effort":"medium","provider":"anthropic"},"plan":{"model":"claude-opus-5-5","effort":"medium","provider":"anthropic"},"prompt":{"model":"claude-opus-5-5","effort":"medium","provider":"anthropic"}},"prompt":{"variant":"b","references":"exact_admin"},"scenarios":{"lifestyle":true,"reklamowa":false},"text_budget_usd":3,"description_min_chars":80}');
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
  p_metadata jsonb default '{}'::jsonb, p_on_behalf_of uuid default null) returns void language sql security definer set search_path = public as
  \$f\$ insert into public.activity values (p_action, auth.uid(), p_metadata) \$f\$;
create table public.ai_engine_runs (
  id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(),
  tool_key text not null default 'prompts', workspace_id uuid, user_id uuid, status text not null, error text, run_kind text not null,
  engine_version text, input jsonb not null default '{}'::jsonb, outputs jsonb not null default '[]'::jsonb,
  progress jsonb not null default '{}'::jsonb, expected_outputs integer, credits numeric(14,2) default 0,
  locked_until timestamptz, lease_owner text, updated_at timestamptz not null default now(), finished_at timestamptz);
create table public.ai_engine_step_runs (id uuid primary key default gen_random_uuid(), run_id uuid not null, "position" smallint not null,
  item_index smallint not null, status text not null, error_code text, output jsonb not null default '{}'::jsonb);
create view vault.decrypted_secrets as select null::text as name, null::text as decrypted_secret where false;

insert into public.profiles (id, role) values ('$U1', 'user'), ('$U2', 'user'), ('$U3', 'user'), ('$UA', 'admin');
insert into public.workspaces values ('$W1'), ('$W2');
insert into public.workspace_members (workspace_id, user_id) values ('$W1', '$U1'), ('$W1', '$U3'), ('$W2', '$U2'), ('$W2', '$UA');
insert into public.knowledge_versions values
  ('$K5', 'grovshot_shot', 5, true, 'b7e4ee809d1f9105be8f777b7240754e40f02a27a6c444c3e5305de214b540f1', '{}'),
  ('$K6', 'grovshot_shot', 6, false, repeat('c', 64), '{}');

-- the orders
create function pg_temp.shots_asm(p_texts text[], p_blocked text[]) returns jsonb language sql as \$f\$
  select jsonb_build_object('shots', jsonb_agg(jsonb_build_object('numer', i, 'text', p_texts[i], 'blocked', p_blocked[i]) order by i))
    from generate_subscripts(p_texts, 1) i \$f\$;
insert into public.ai_engine_runs (id, workspace_id, user_id, status, error, run_kind, engine_version, input, progress, expected_outputs, credits, created_at, finished_at) values
  ('$RA', '$W1', '$U1', 'partial', null, 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"4:5","resolution":"2K","quote":{"unit":1,"analysis":2}}', '{"planned":"5"}', 5, 3, now() - interval '2 hours', now() - interval '110 minutes'),
  ('$RB', '$W1', '$U1', 'partial', null, 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"1:1","resolution":"2K","quote":{"unit":1,"analysis":2}}', '{"planned":"5"}', 5, 6, now() - interval '90 minutes', now() - interval '80 minutes'),
  ('$RC', '$W1', '$U1', 'partial', null, 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"1:1","resolution":"2K","quote":{"unit":1,"analysis":2}}', '{"planned":"2"}', 2, 3, now() - interval '70 minutes', now() - interval '60 minutes'),
  ('$RD', '$W1', '$U1', 'failed', 'analysis_unavailable', 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"1:1","resolution":"2K","quote":{"unit":1,"analysis":2}}', '{"stage":"failed"}', 3, 0, now() - interval '50 minutes', now() - interval '49 minutes'),
  ('$RE', '$W1', '$U1', 'running', null, 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"1:1","resolution":"2K","quote":{"unit":1.25,"analysis":2}}', '{"planned":"3","stage":"images"}', 3, 0, now() - interval '27 hours', null),
  ('$RF', '$W1', '$U1', 'running', null, 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"1:1","resolution":"2K","quote":{"unit":1,"analysis":2}}', '{"planned":"2"}', 2, 0, now() - interval '27 hours', null),
  ('$RG', '$W1', '$U1', 'running', null, 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"1:1","resolution":"2K","quote":{"unit":1,"analysis":2}}', '{"planned":"2"}', 2, 0, now() - interval '27 hours', null),
  ('$RH', '$W1', '$U1', 'running', null, 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"1:1","resolution":"2K","quote":{"unit":1,"analysis":2}}', '{"planned":"2"}', 2, 0, now() - interval '1 hour', null),
  ('$RX', '$W2', '$U2', 'partial', null, 'grovshot', 'grovshot-lifestyle-1.1', '{"pipeline":"lifestyle","aspect_ratio":"1:1","resolution":"2K","quote":{"unit":1,"analysis":2}}', '{"planned":"1"}', 2, 3, now() - interval '30 minutes', now() - interval '20 minutes');
update public.ai_engine_runs set locked_until = now() + interval '5 minutes', lease_owner = 'gsv2:live' where id = '$RG';
-- assemble (10/30) + settle (9/n) rows
insert into public.ai_engine_step_runs (run_id, "position", item_index, status, error_code, output) values
  ('$RA', 10, 30, 'succeeded', null, pg_temp.shots_asm(array['','','','','p5'], array['reference_invalid_plan','reference_invalid_plan','reference_invalid_plan','reference_invalid_plan',null])),
  ('$RA', 9, 0, 'failed', 'reference_invalid_plan', '{}'), ('$RA', 9, 1, 'failed', 'reference_invalid_plan', '{}'),
  ('$RA', 9, 2, 'failed', 'reference_invalid_plan', '{}'), ('$RA', 9, 3, 'failed', 'reference_invalid_plan', '{}'),
  ('$RA', 9, 4, 'succeeded', null, '{}'),
  ('$RB', 10, 30, 'succeeded', null, pg_temp.shots_asm(array['p1','p2','p3','p4','p5'], array[null,null,null,null,null]::text[])),
  ('$RB', 9, 0, 'succeeded', null, '{}'), ('$RB', 9, 1, 'succeeded', null, '{}'), ('$RB', 9, 2, 'succeeded', null, '{}'),
  ('$RB', 9, 3, 'succeeded', null, '{}'), ('$RB', 9, 4, 'failed', 'image_failed', '{}'),
  ('$RB', 5, 20, 'failed', 'provider_5xx', '{}'), ('$RB', 5, 21, 'succeeded', null, '{"ok":false}'),
  ('$RC', 10, 30, 'succeeded', null, pg_temp.shots_asm(array['p1','p2'], array[null,null]::text[])),
  ('$RC', 9, 0, 'succeeded', null, '{}'), ('$RC', 6, 5, 'succeeded', null, '{}'), ('$RC', 9, 1, 'failed', 'image_failed', '{}'),
  ('$RE', 10, 30, 'succeeded', null, pg_temp.shots_asm(array['p1','p2','p3'], array[null,null,null]::text[])),
  ('$RE', 6, 0, 'succeeded', null, '{}'), ('$RE', 9, 0, 'succeeded', null, '{}'),
  ('$RF', 6, 0, 'running', null, '{}'),
  ('$RX', 10, 30, 'succeeded', null, pg_temp.shots_asm(array['p1','p2'], array[null,null]::text[])),
  ('$RX', 9, 0, 'succeeded', null, '{}'), ('$RX', 9, 1, 'failed', 'image_failed', '{}');
SQL

# ── the bug, shown on the code 0187 replaces ────────────────────────────────
q "$OLD_STATES" >/dev/null
check "CONTROL 0162: a finished order's unsettled shot reads queued (the bug)" \
  "$(q "select public.grovshot_shot_states(r)->2->>'state' from public.ai_engine_runs r where id = '$RE'" | sed 's/.*/&/')" "queued"

# ── apply (twice) ───────────────────────────────────────────────────────────
ROWS_BEFORE=$(q "select md5(string_agg(r::text, '|' order by r.id)) from public.ai_engine_runs r")/$(q "select md5(string_agg(s::text, '|' order by s.id)) from public.ai_engine_step_runs s")
PGOPTIONS="-c client_min_messages=warning" "${PSQL[@]}" -f "$F" >/dev/null
OUT=$(PGOPTIONS="-c client_min_messages=warning" "${PSQL[@]}" -f "$F" 2>&1 >/dev/null || echo FAILED)
check "0187 applies and re-runs cleanly" "$(echo "$OUT" | grep -c FAILED)" "0"
check "0187 changed no order, no step (byte for byte)" \
  "$(q "select md5(string_agg(r::text, '|' order by r.id)) from public.ai_engine_runs r")/$(q "select md5(string_agg(s::text, '|' order by s.id)) from public.ai_engine_step_runs s")" "$ROWS_BEFORE"

echo "— versions"
check "v1 seeded once: production, grovshot-lifestyle-1.1, live settings, ACTIVE knowledge v5" \
  "$(q "select count(*)||'/'||max(status)||'/'||max(engine_impl)||'/'||max(kb_version)||'/'||bool_and(settings = (select value from public.app_settings where key='grovshot_shot'))||'/'||max(prompt_variant)||'/'||max(reference_mode) from public.grovshot_engine_versions")" \
  "1/production/grovshot-lifestyle-1.1/5/true/b/exact_admin"
check "v1 models = Opus 5.5 medium ×3 + Nano Banana Pro" \
  "$(q "select (models->'card'->>'model')||'/'||(models->'plan'->>'effort')||'/'||(models->'prompt'->>'model')||'/'||(models->'image'->>'identifier') from public.grovshot_engine_versions where number = 1")" \
  "claude-opus-5-5/medium/claude-opus-5-5/gemini-3-pro-image"
check "v1 replays 1.0 and 1.1 orders (explicit compatibility)" \
  "$(q "select compat::text from public.grovshot_engine_versions where number = 1")" '["grovshot-lifestyle-1.0", "grovshot-lifestyle-1.1"]'
check "a release snapshot is immutable (settings)" \
  "$(q "update public.grovshot_engine_versions set settings = '{}' where number = 1" 2>&1 | grep -o 'grovshot_engine_version_immutable' | head -1)" "grovshot_engine_version_immutable"
check "a release cannot be deleted" \
  "$(q "delete from public.grovshot_engine_versions where number = 1" 2>&1 | grep -o 'grovshot_engine_version_immutable' | head -1)" "grovshot_engine_version_immutable"
check "members cannot write releases directly" \
  "$(as_user "$U1" "insert into public.grovshot_engine_versions (number) values (9)" | grep -o 'permission denied' | head -1)" "permission denied"
check "a customer cannot create a release" \
  "$(as_user "$U1" "select public.grovshot_engine_version_create('{\"name\":\"x\",\"engine_impl\":\"grovshot-lifestyle-1.1\",\"image_model\":\"gemini-3-pro-image\"}')")" "forbidden"
check "a customer cannot list releases" "$(as_user "$U1" "select public.grovshot_engine_versions_list()")" "forbidden"
check "a customer reads no release rows" "$(as_user "$U1" "select count(*) from public.grovshot_engine_versions")" "0"

# T15: an admin changes the live config and snapshots it as a TEST version.
q "update public.app_settings set value = jsonb_set(value, '{text_budget_usd}', '4') where key = 'grovshot_shot'; update public.knowledge_versions set active = (id = '$K6') where tool_key = 'grovshot_shot'" >/dev/null
V2=$(as_user "$UA" "select public.grovshot_engine_version_create('{\"name\":\"GrovShot 1.2 test\",\"description\":\"d\",\"engine_impl\":\"grovshot-lifestyle-1.1\",\"image_model\":\"gemini-3-pro-image\",\"compat\":[\"grovshot-lifestyle-1.1\"]}')->>'id'")
check "T15 a new version starts as Testowa; production stays v1" \
  "$(q "select string_agg(number||':'||status, ',' order by number) from public.grovshot_engine_versions")" "1:production,2:test"
check "T15 the test version snapshots the live config (KB v6, budget 4)" \
  "$(q "select kb_version||'/'||(settings->>'text_budget_usd') from public.grovshot_engine_versions where number = 2")" "6/4"
check "T19 a customer's new order is handed v1 (production)" \
  "$(as_user "$U1" "select public.grovshot_engine_version_pick('$TOKEN')->>'number'")" "1"
check "T19 an admin's new order is handed the test version" \
  "$(as_user "$UA" "select public.grovshot_engine_version_pick('$TOKEN')->>'number'")" "2"
check "pick needs the server token" "$(as_user "$U1" "select public.grovshot_engine_version_pick('wrong')")" "forbidden"
check "get by id needs the server token" "$(as_user "$U1" "select public.grovshot_engine_version_get('wrong', '$V2')")" "forbidden"

# T16: publish needs the version number as confirmation; then rollback.
check "T16 publish without confirmation is refused" \
  "$(as_user "$UA" "select public.grovshot_engine_version_set('$V2', 'publish', 1, null)->>'error'")" "confirmation_required"
check "a customer cannot publish" "$(as_user "$U1" "select public.grovshot_engine_version_set('$V2', 'publish', 2, null)")" "forbidden"
q "update public.ai_engine_runs set input = input || jsonb_build_object('release', jsonb_build_object('id', (select id from public.grovshot_engine_versions where number = 1), 'number', 1)) where id = '$RH'" >/dev/null
BEFORE=$(q "select md5(input::text) from public.ai_engine_runs where id = '$RH'")
check "T16 publish v2 with confirmation" \
  "$(as_user "$UA" "select public.grovshot_engine_version_set('$V2', 'publish', 2, 'ok')->>'action'")" "published"
check "T16 v2 production, v1 archived, no test version left" \
  "$(q "select string_agg(number||':'||status, ',' order by number) from public.grovshot_engine_versions")" "1:archived,2:production"
check "T17 an open order pinned to v1 keeps v1 after the publication" \
  "$(q "select (md5(input::text) = '$BEFORE')::text||'/'||(input->'release'->>'number') from public.ai_engine_runs where id = '$RH'")" "true/1"
check "T16 customers now get v2" "$(as_user "$U1" "select public.grovshot_engine_version_pick('$TOKEN')->>'number'")" "2"
V1=$(q "select id from public.grovshot_engine_versions where number = 1")
check "T16 rollback = publish v1 again (recorded as rolled_back)" \
  "$(as_user "$UA" "select public.grovshot_engine_version_set('$V1', 'publish', 1, 'rollback')->>'action'")" "rolled_back"
check "T16 after rollback: v1 production, v2 archived" \
  "$(q "select string_agg(number||':'||status, ',' order by number) from public.grovshot_engine_versions")" "1:production,2:archived"
check "production cannot be archived (never left empty)" \
  "$(as_user "$UA" "select public.grovshot_engine_version_set('$V1', 'archive', null, null)->>'error'")" "is_production"
check "history: created, published, rolled_back (+ v1 seed) with actors" \
  "$(q "select string_agg(action, ',' order by at, action) from public.grovshot_engine_version_events")" "published,created,published,rolled_back"
check "the admin list carries versions, events and the order count" \
  "$(as_user "$UA" "select jsonb_array_length(l->'versions')||'/'||jsonb_array_length(l->'events')||'/'||(l->'versions'->1->>'orders') from (select public.grovshot_engine_versions_list() l) x")" "2/4/1"
check "every admin action went to the activity log" \
  "$(q "select count(*) from public.activity where action like 'admin.grovshot_engine_version_%'")" "3"

echo "— shot states"
check "a finished order's unsettled shot now reads not_delivered" \
  "$(q "update public.ai_engine_runs set status = 'partial' where id = '$RE'; select public.grovshot_shot_states(r)->2->>'state' from public.ai_engine_runs r where id = '$RE'; update public.ai_engine_runs set status = 'running' where id = '$RE'" | grep -v '^$' | head -1)" "not_delivered"
check "an open order's unsettled shot still reads queued" \
  "$(q "select public.grovshot_shot_states(r)->2->>'state' from public.ai_engine_runs r where id = '$RE'")" "queued"

echo "— failed-shot notices (T6, T7, T11)"
L1=$(as_user "$U1" "select public.grovshot_failed_shots('$W1')::text")
cnt() { echo "$L1" | python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
check "T7 incident A: four notices, reason blocked, not retryable, not charged" \
  "$(cnt "','.join(sorted(set(f\"{i['reason']}:{i['retryable']}:{i['charge']}\" for i in d['items'] if i['run_id']=='$RA')))+'/'+str(sum(1 for i in d['items'] if i['run_id']=='$RA'))")" "blocked:False:not_charged/4"
check "T6 incident B: one notice (shot 5), retryable, not charged, 2 paid calls counted" \
  "$(cnt "[f\"{i['shot']}:{i['reason']}:{i['retryable']}:{i['charge']}\" for i in d['items'] if i['run_id']=='$RB']")" "['5:unavailable:True:not_charged']"
check "a charged-then-refunded shot says refunded (never for a shot never charged)" \
  "$(cnt "[i['charge'] for i in d['items'] if i['run_id']=='$RC']")" "['refunded']"
check "an order that ended before a plan: one notice (shot 0), nothing to retry" \
  "$(cnt "[f\"{i['shot']}:{i['reason']}:{i['retryable']}:{i['charge']}\" for i in d['items'] if i['run_id']=='$RD']")" "['0:order_failed:False:not_charged']"
check "open orders have no notices" "$(cnt "sum(1 for i in d['items'] if i['run_id'] in ('$RE','$RF','$RG','$RH'))")" "0"
check "the format of the notice is the order's own" "$(cnt "[i['aspect_ratio'] for i in d['items'] if i['run_id']=='$RA'][0]")" "4:5"
check "T11 the same list from another device / after a refresh (server state)" \
  "$(as_user "$U1" "select md5(public.grovshot_failed_shots('$W1')::text)")" "$(echo -n "$L1" | md5sum | cut -d' ' -f1)"
check "another customer never sees them" "$(as_user "$U2" "select public.grovshot_failed_shots('$W1')->>'error'")" "forbidden"
check "a teammate sees only their own orders' notices" "$(as_user "$U3" "select jsonb_array_length(public.grovshot_failed_shots('$W1')->'items')")" "0"

echo "— retry state (T12, T13)"
rs() { as_user "$1" "select public.grovshot_shot_retry_state('$TOKEN', '$2', $3)::text"; }
check "T12 the missing shot 5 of B is retryable, seeded by its latest attempt" \
  "$(rs "$U1" "$RB" 5 | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['state'], d['retryable'], d['latest_run_id'])")" "missing True $RB"
check "T12 a delivered shot of B is never regenerated by a retry" "$(rs "$U1" "$RB" 2 | python3 -c "import json,sys; print(json.load(sys.stdin)['state'])")" "delivered"
check "a blocked shot of A has no prompt to retry" \
  "$(rs "$U1" "$RA" 1 | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['retryable'], d['reason'])")" "False no_prompt"
check "retry state needs the server token" "$(as_user "$U1" "select public.grovshot_shot_retry_state('wrong', '$RB', 5)")" "forbidden"
check "another customer's order reads not_found" "$(rs "$U2" "$RB" 5 | python3 -c "import json,sys; print(json.load(sys.stdin)['state'])")" "not_found"
check "an open order reads order_in_progress" "$(rs "$U1" "$RH" 1 | python3 -c "import json,sys; print(json.load(sys.stdin)['state'])")" "order_in_progress"
# The retry is created (one run, whatever the number of clicks: same idempotency seed) and is running.
q "insert into public.ai_engine_runs (id, workspace_id, user_id, status, run_kind, input, expected_outputs, created_at) values ('$RR1', '$W1', '$U1', 'running', 'grovshot', '{\"pipeline\":\"lifestyle\",\"regen\":{\"source_run_id\":\"$RB\",\"shot\":5}}', 1, now())" >/dev/null
check "T13 while the retry runs: in_progress with ITS run id (a second device adopts it)" \
  "$(rs "$U1" "$RB" 5 | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['state'], d['run_id'])")" "in_progress $RR1"
check "T13 the notice is hidden while the retry runs" \
  "$(as_user "$U1" "select count(*) from jsonb_array_elements(public.grovshot_failed_shots('$W1')->'items') i where i->>'run_id' = '$RB'")" "0"
q "update public.ai_engine_runs set status = 'failed', finished_at = now() where id = '$RR1'; insert into public.ai_engine_step_runs (run_id, \"position\", item_index, status, error_code) values ('$RR1', 9, 0, 'failed', 'safety_refused')" >/dev/null
check "a failed retry brings the notice back: new attempt, 2 attempts, safety → not retryable" \
  "$(as_user "$U1" "select string_agg((i->>'attempt_run_id')||':'||(i->>'attempts')||':'||(i->>'reason')||':'||(i->>'retryable'), ',') from jsonb_array_elements(public.grovshot_failed_shots('$W1')->'items') i where i->>'run_id' = '$RB'")" \
  "$RR1:2:safety:false"
check "a safety refusal is never retried (the provider's filter stands)" \
  "$(rs "$U1" "$RB" 5 | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['retryable'], d['reason'])")" "False safety"
q "update public.ai_engine_step_runs set error_code = 'image_failed' where run_id = '$RR1'" >/dev/null
q "update public.ai_engine_step_runs set status = 'succeeded', error_code = null where run_id = '$RR1' and \"position\" = 9; update public.ai_engine_runs set status = 'ok' where id = '$RR1'" >/dev/null
check "a delivered retry ends the notice and the shot reads delivered" \
  "$(as_user "$U1" "select count(*) from jsonb_array_elements(public.grovshot_failed_shots('$W1')->'items') i where i->>'run_id' = '$RB'")/$(rs "$U1" "$RB" 5 | python3 -c "import json,sys; print(json.load(sys.stdin)['state'])")" "0/delivered"

echo "— dismissal (T14)"
STEPS=$(q "select count(*) from public.ai_engine_step_runs where run_id = '$RC'")
check "T14 dismiss the refunded shot's notice" \
  "$(as_user "$U1" "select public.grovshot_failed_shot_dismiss('$RC', 2, '$RC')->>'ok'")" "true"
check "T14 the notice is gone on every device" \
  "$(as_user "$U1" "select count(*) from jsonb_array_elements(public.grovshot_failed_shots('$W1')->'items') i where i->>'run_id' = '$RC'")" "0"
check "T14 the order, its steps and its state are untouched" \
  "$(q "select status||'/'||credits from public.ai_engine_runs where id = '$RC'")/$(q "select count(*) from public.ai_engine_step_runs where run_id = '$RC'")" "partial/3.00/$STEPS"
check "dismissing twice is harmless" "$(as_user "$U1" "select public.grovshot_failed_shot_dismiss('$RC', 2, '$RC')->>'ok'")" "true"
check "nobody else can dismiss" "$(as_user "$U2" "select public.grovshot_failed_shot_dismiss('$RA', 1, '$RA')->>'error'")" "not_found"
check "a foreign attempt id is refused" "$(as_user "$U1" "select public.grovshot_failed_shot_dismiss('$RA', 1, '$RX')->>'error'")" "not_found"
check "members cannot write dismissals directly" \
  "$(as_user "$U1" "insert into public.grovshot_shot_dismissals values ('$RA', 1, '$RA', '$U1', '$W1')" | grep -o 'permission denied' | head -1)" "permission denied"

echo "— stale orders (no order runs forever)"
q "$OLD_TICK" >/dev/null
q "select public.grovshot_worker_tick()" >/dev/null
check "CONTROL 0163: the tick leaves a 27 h old open order open (the bug)" "$(q "select status from public.ai_engine_runs where id = '$RE'")" "running"
PGOPTIONS="-c client_min_messages=warning" "${PSQL[@]}" -f "$F" >/dev/null
# (the 1 h order RH is still due, so the tick goes on to the POST — no vault here: not_configured)
check "the tick closes the 27 h order with no charge in flight, then still posts for the due ones" \
  "$(q "select public.grovshot_worker_tick()")/$(q "select status||'/'||error||'/'||credits from public.ai_engine_runs where id = '$RE'")" "not_configured/partial/expired/3.25"
check "with nothing due, the tick reports what it closed" \
  "$(q "update public.ai_engine_runs set status = 'ok' where id = '$RH'; update public.ai_engine_runs set status = 'running', error = null where id = '$RE'; select public.grovshot_worker_tick(); update public.ai_engine_runs set status = 'running' where id = '$RH'" | grep -v '^$' | head -1)" "idle:expired=1"
check "…its delivered shot stays, the two unsettled ones read not_delivered" \
  "$(q "select string_agg(e->>'state', ',') from public.ai_engine_runs r, jsonb_array_elements(public.grovshot_shot_states(r)) e where r.id = '$RE'")" "delivered,not_delivered,not_delivered"
check "…and their notices say expired, retryable on their stored prompts" \
  "$(as_user "$U1" "select string_agg((i->>'shot')||':'||(i->>'reason')||':'||(i->>'retryable'), ',' order by (i->>'shot')) from jsonb_array_elements(public.grovshot_failed_shots('$W1')->'items') i where i->>'run_id' = '$RE'")" "2:expired:true,3:expired:true"
check "an order with a charge in flight is never closed by the sweep" "$(q "select status from public.ai_engine_runs where id = '$RF'")" "running"
check "…an admin sees it for review" "$(as_user "$UA" "select jsonb_array_length(public.grovshot_stale_review())")" "2"
check "an order with a live lease is untouched" "$(q "select status from public.ai_engine_runs where id = '$RG'")" "running"
check "a 1 h old order is untouched" "$(q "select status from public.ai_engine_runs where id = '$RH'")" "running"
check "the status door names expired (not common_error)" \
  "$(as_user "$U1" "select coalesce(public.grovshot_run_status('$RE')->>'error', 'none')")" "none"
q "update public.ai_engine_runs set status = 'failed' where id = '$RE'" >/dev/null
check "a failed expired order reads expired at the status door" "$(as_user "$U1" "select public.grovshot_run_status('$RE')->>'error'")" "expired"
check "customers cannot run the sweep" "$(as_user "$U1" "select public.grovshot_srv_expire_stale()" | grep -o 'permission denied' | head -1)" "permission denied"

echo
if [ "$fails" -eq 0 ]; then echo "grovshot-stability-sql: all checks passed"; else echo "grovshot-stability-sql: $fails check(s) FAILED"; exit 1; fi
