#!/usr/bin/env bash
#
# /HOME LAYOUT (0170), PROVEN AGAINST A REAL POSTGRES.
#
# 0170 is loaded VERBATIM (twice: it must re-run cleanly) on the shape of the
# tables it touches (is_admin from 0002; content_versions as 0155 left it).
# What has to hold:
#   · only an admin writes, and only through home_layout_write (no direct
#     insert/update for a member, no read of the table for a member);
#   · a signed-in member reads the published document (and nothing else);
#   · compare-and-set: a stale or missing base is refused, nothing written;
#   · every write leaves ONE history row (target layout) with before/after —
#     so "Cofnij" can restore the exact earlier document;
#   · a write that changes nothing is refused (noop), a bad document too;
#   · the earlier history targets (text, slot, cms, faq) are still accepted.
#
#   bash scripts/pg-harness-up.sh && npm run test:homelayout:sql
set -euo pipefail

PGSOCK="${PGSOCK:-/tmp/pgtest}"
PGPORT="${PGPORT:-5433}"
DB="${HOMELAYOUT_DB:-home_layout_sqltest}"
PSQL0=(psql -h "$PGSOCK" -p "$PGPORT" -U postgres -v ON_ERROR_STOP=1 -X -q -t -A)
PSQL=("${PSQL0[@]}" -d "$DB")

if ! "${PSQL0[@]}" -d postgres -c 'select 1' >/dev/null 2>&1; then
  echo "homelayout-sql: no harness on $PGSOCK:$PGPORT — run: bash scripts/pg-harness-up.sh" >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M="$ROOT/supabase/migrations"
MIG="$M/0170_home_layout.sql"
extract() { awk -v start="^create (or replace )?function public[.]$2[(]" -v stop="$3" '$0 ~ start {on=1} on {print} on && $0 ~ stop {exit}' "$1"; }
IS_ADMIN=$(extract "$M/0002_functions_and_triggers.sql" is_admin '^[$][$];')
[ -n "$IS_ADMIN" ] || { echo "homelayout-sql: could not extract is_admin" >&2; exit 2; }

cleanup() { [ "${KEEP_DB:-0}" = "1" ] || "${PSQL0[@]}" -d postgres -c "drop database if exists $DB with (force)" >/dev/null 2>&1 || true; }
trap cleanup EXIT
PGOPTIONS="-c client_min_messages=warning" "${PSQL0[@]}" -d postgres -c "drop database if exists $DB with (force)" >/dev/null
"${PSQL0[@]}" -d postgres -c "create database $DB" >/dev/null

fails=0
check() { if [ "$2" = "$3" ]; then echo "  ✓ $1"; else echo "  ✗ $1 — got [$2], expected [$3]"; fails=$((fails+1)); fi; }
q() { "${PSQL[@]}" -c "$1"; }
as_user() { "${PSQL[@]}" -c "set role authenticated; set request.jwt.claim.sub = '$1'; $2" 2>&1 | sed -n 's/^.*ERROR:  //p;/ERROR/!p' | head -1; }

UA=00000000-0000-0000-0000-00000000000a
U1=00000000-0000-0000-0000-000000000001

"${PSQL[@]}" >/dev/null <<SQL
set client_min_messages = warning;
create schema auth;
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end \$\$;
grant usage on schema public, auth to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  \$f\$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid \$f\$;
create table public.profiles (id uuid primary key, role text not null default 'user');
insert into public.profiles values ('$UA', 'admin'), ('$U1', 'user');
$IS_ADMIN
create table public.content_versions (
  id uuid primary key default gen_random_uuid(),
  target text not null, key text not null, locale text, action text not null,
  before jsonb, after jsonb, created_at timestamptz not null default now(), created_by uuid);
alter table public.content_versions add constraint content_versions_target_check check (target in ('text', 'slot', 'cms', 'faq'));
insert into public.content_versions (target, key, action) values ('faq', 'faq:item:x', 'save');
SQL

echo "0170 — loaded verbatim, twice"
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$MIG" >/dev/null
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$MIG" >/dev/null
check "re-runs cleanly: one table, both functions, the earlier history kept" \
  "$(q "select count(*) from pg_tables where tablename='home_layout'")/$(q "select count(*) from pg_proc where proname in ('home_layout_write','home_layout_published')")/$(q "select count(*) from content_versions where target='faq'")" "1/2/1"

DOC1='{"v":1,"sections":[{"id":"carousel","hidden":true}]}'
DOC2='{"v":1,"sections":[{"id":"carousel"}]}'

echo "who may write"
check "a member cannot write through the function" "$(as_user $U1 "select public.home_layout_write('$DOC1'::jsonb, null, 'save')")" "not_admin"
check "a member cannot insert into the table directly" "$(as_user $U1 "insert into public.home_layout (doc) values ('$DOC1'::jsonb)" | grep -c 'permission denied\|row-level security')" "1"
check "a member reads nothing while no layout exists (default page)" "$(as_user $U1 "select coalesce(public.home_layout_published()::text, 'null')")" "null"

echo "writes, compare-and-set, history"
r1=$(as_user $UA "select public.home_layout_write('$DOC1'::jsonb, null, 'save')->>'updated_at'")
check "the admin's first write (base null) is accepted" "$([ -n "$r1" ] && echo ok)" "ok"
check "a member reads the published document" "$(as_user $U1 "select public.home_layout_published()->'doc'->'sections'->0->>'hidden'")" "true"
check "a member cannot read the table itself (only the document, through the function)" "$(as_user $U1 "select count(*) from public.home_layout")" "0"
check "a stale base (null) is a conflict and writes nothing" "$(as_user $UA "select public.home_layout_write('$DOC2'::jsonb, null, 'save')")" "conflict"
check "…a wrong base too" "$(as_user $UA "select public.home_layout_write('$DOC2'::jsonb, '2000-01-01'::timestamptz, 'save')")" "conflict"
check "the same document again is a noop" "$(as_user $UA "select public.home_layout_write('$DOC1'::jsonb, '$r1'::timestamptz, 'save')")" "noop"
r2=$(as_user $UA "select public.home_layout_write('$DOC2'::jsonb, '$r1'::timestamptz, 'save')->>'updated_at'")
check "with the current base the next change is accepted" "$([ -n "$r2" ] && echo ok)" "ok"
check "two writes = two history rows (target layout, who, before/after)" \
  "$(q "select count(*) from content_versions where target='layout' and key='home' and created_by='$UA'")" "2"
check "the second row's BEFORE is exactly the first document (what Cofnij restores)" \
  "$(q "select (before->'doc') = '$DOC1'::jsonb from content_versions where target='layout' order by created_at desc limit 1")" "t"
check "restoring it is a 'restore' write with its own history row" \
  "$(as_user $UA "select (public.home_layout_write('$DOC1'::jsonb, '$r2'::timestamptz, 'restore') ? 'updated_at')::text")/$(q "select action from content_versions where target='layout' order by created_at desc limit 1")" "true/restore"
check "a bad document is refused" "$(as_user $UA "select public.home_layout_write('[1]'::jsonb, null, 'save')")" "bad_input"
check "an unknown action is refused" "$(as_user $UA "select public.home_layout_write('$DOC1'::jsonb, null, 'drop')")" "bad_action"
check "the earlier history targets still insert (text, slot, cms, faq)" \
  "$(q "insert into content_versions (target, key, action) values ('text','a.b','save'),('slot','s','save'),('cms','c','save'),('faq','f','save') returning 1" | wc -l | tr -d ' ')" "4"

# 0190 (04.12.2026): the public "/" renders the same Start for a visitor, so
# the visitor reads the same published layout — through the function only.
as_anon() { "${PSQL[@]}" -c "set role anon; $1" 2>&1 | sed -n 's/^.*ERROR:  //p;/ERROR/!p' | head -1; }
echo "0190 — a visitor reads the published layout (and nothing else)"
check "before 0190 a visitor may not call the reader" \
  "$(as_anon "select public.home_layout_published() is not null" | grep -c 'permission denied')" "1"
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$M/0190_home_layout_public_read.sql" >/dev/null
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$M/0190_home_layout_public_read.sql" >/dev/null
check "after 0190 (run twice) a visitor reads the same document a customer reads" \
  "$(as_anon "select (public.home_layout_published()->'doc') = '$DOC1'::jsonb")" "t"
check "…but still not the table itself (RLS: admins only)" "$(as_anon "select count(*) from public.home_layout")" "0"
check "…and cannot write: not through the writer" \
  "$(as_anon "select public.home_layout_write('$DOC2'::jsonb, null, 'save')" | grep -c 'permission denied')" "1"
check "…nor into the table directly" \
  "$(as_anon "insert into public.home_layout (doc) values ('$DOC2'::jsonb)" | grep -c 'permission denied\|row-level security')" "1"
check "the rollback (revoke from anon) closes it again" \
  "$("${PSQL[@]}" -c "revoke execute on function public.home_layout_published() from anon" >/dev/null; as_anon "select public.home_layout_published() is not null" | grep -c 'permission denied')" "1"

# 0191 (04.12.2026): the stored layout's tool bindings — by id AND old value,
# idempotent, one history row, nothing else touched.
echo "0191 — tool bindings fixed in the stored layout"
PROD='{"v":1,"seq":{"sessions":16,"showcase":12,"thumbnails":20,"beforeAfter":6},"sections":[{"id":"carousel"},{"id":"upload","hidden":true},{"id":"beforeAfter"},{"id":"promo3","item":"ecommerce.set"},{"id":"showcase"}],"beforeAfter":[{"n":1,"id":"ba-1","from":"thumbnail","item":"ecommerce.thumbnail","industry":"home_garden"},{"n":2,"id":"ba-2","from":"retouch","item":"retouch","industry":"beauty"},{"n":3,"id":"ba-3","from":"context","item":"ecommerce.context","industry":"pets"},{"n":4,"id":"ba-4","from":"packshot","item":"ecommerce.packshot","industry":"tools","hidden":true},{"n":5,"id":"ba-5","from":"grovshot","item":"generator","industry":"fashion"},{"n":6,"id":"ba-6","from":"whiteBg","item":"custom","industry":"automotive"}],"carousel":[{"id":"c-x","item":"retouch"}]}'
q "update public.home_layout set doc = '$PROD'::jsonb where id = 'home'" >/dev/null
before_rows=$(q "select count(*) from content_versions where target='layout'")
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$M/0191_home_layout_tool_bindings.sql" >/dev/null
check "ba-3 → retouch, ba-4 → ecommerce.thumbnail (its hidden flag kept); ba-6 an admin had changed (custom) is left alone" \
  "$(q "select string_agg(e->>'id' || '=' || (e->>'item') || coalesce(':' || (e->>'hidden'), ''), ',' order by ord) from home_layout, jsonb_array_elements(doc->'beforeAfter') with ordinality x(e, ord)")" \
  "ba-1=ecommerce.thumbnail,ba-2=retouch,ba-3=retouch,ba-4=ecommerce.thumbnail:true,ba-5=generator,ba-6=custom"
check "promo3's stored old binding dropped (the new default applies); order, seq, n, from, industry and the other lists untouched" \
  "$(q "select (doc->'sections'->3) = '{\"id\":\"promo3\"}'::jsonb and (doc->'seq') = '$PROD'::jsonb->'seq' and (doc->'carousel') = '$PROD'::jsonb->'carousel' and (select string_agg(s->>'id', ',' order by o) from jsonb_array_elements(doc->'sections') with ordinality y(s, o)) = 'carousel,upload,beforeAfter,promo3,showcase' and (doc->'beforeAfter'->2->>'from') = 'context' and (doc->'beforeAfter'->2->>'industry') = 'pets' and (doc->'beforeAfter'->2->>'n') = '3' from home_layout")" "t"
check "one history row, its BEFORE the exact earlier document (reversible)" \
  "$(( $(q "select count(*) from content_versions where target='layout'") - before_rows ))/$(q "select (before->'doc') = '$PROD'::jsonb and after->>'migration' = '0191' from content_versions where target='layout' order by created_at desc limit 1")" "1/t"
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$M/0191_home_layout_tool_bindings.sql" >/dev/null
check "a second run changes nothing and writes no history" "$(( $(q "select count(*) from content_versions where target='layout'") - before_rows ))" "1"

# 0192 (04.12.2026): a banner's tablet shape in media_slots.crop.
echo "0192 — media_crop_ok accepts the tablet shape"
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$M/0192_banner_tablet_ratio.sql" >/dev/null
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$M/0192_banner_tablet_ratio.sql" >/dev/null
check "tr 80:17 / 5:4 accepted; 16:9, a number, an unknown key refused; the 0186 keys still accepted" \
  "$(q "select string_agg(public.media_crop_ok(c::jsonb)::text, ',') from (values ('{\"x\":1,\"y\":2,\"zoom\":1,\"tr\":\"80:17\"}'),('{\"x\":1,\"y\":2,\"zoom\":1,\"tr\":\"5:4\"}'),('{\"x\":1,\"y\":2,\"zoom\":1,\"tr\":\"16:9\"}'),('{\"x\":1,\"y\":2,\"zoom\":1,\"tr\":5}'),('{\"x\":1,\"y\":2,\"zoom\":1,\"zz\":1}'),('{\"x\":1,\"y\":2,\"zoom\":1,\"pr\":\"5:4\",\"ov\":40,\"t\":{\"x\":1,\"y\":1,\"zoom\":1},\"m\":{\"x\":1,\"y\":1,\"zoom\":1}}')) v(c)")" \
  "true,true,false,false,false,true"

# 0193 (04.12.2026, hotfix): the four tablet files, pair 2 → GrovShot, caption
# keys, the EN / DE subtitle twins — precise, idempotent, history kept.
echo "0193 — tablet files, before/after bindings, subtitle twins"
q "create table if not exists public.media_assets (id uuid primary key default gen_random_uuid(), kind text not null default 'image', storage_path text, external_url text, title text, mime text, size_bytes bigint, width int, height int, folder text, alt text)" >/dev/null
q "create table if not exists public.media_slots (slot_key text primary key, media_type text not null default 'image', media_id uuid, tablet_media_id uuid, updated_at timestamptz)" >/dev/null
q "create table if not exists public.content_overrides (key text, locale text, value text not null, updated_at timestamptz not null default now(), updated_by uuid, primary key (key, locale))" >/dev/null
q "insert into media_assets (id, kind, storage_path) values ('00000000-0000-0000-0000-0000000000a1', 'image', 'x.png'), ('00000000-0000-0000-0000-0000000000a2', 'video', 'v.mp4'), ('00000000-0000-0000-0000-0000000000a3', 'image', 'own-tablet.png')" >/dev/null
q "insert into media_slots values ('homeMedia.promo.1', 'image', '00000000-0000-0000-0000-0000000000a1', null), ('homeMedia.promo.2', 'video', '00000000-0000-0000-0000-0000000000a2', null), ('homeMedia.promo.3', 'image', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a3'), ('homeMedia.showcase.visual', 'image', '00000000-0000-0000-0000-0000000000a1', null)" >/dev/null
q "insert into content_overrides (key, locale, value) values ('sellerHome.industry.beauty', 'pl', 'Akcesoria dla zwierząt'), ('sellerHome.industry.pets', 'pl', 'Smartwatche'), ('sellerHome.industry.pets', 'en', 'Wearables'), ('sellerHome.industry.tools', 'pl', 'Coś innego')" >/dev/null
P93='{"v":1,"seq":{"beforeAfter":6},"sections":[{"id":"beforeAfter"}],"beforeAfter":[{"n":1,"id":"ba-1","from":"thumbnail","item":"ecommerce.thumbnail","industry":"home_garden"},{"n":2,"id":"ba-2","from":"retouch","item":"retouch","industry":"beauty"},{"n":3,"id":"ba-3","from":"context","item":"retouch","industry":"pets"},{"n":4,"id":"ba-4","from":"packshot","item":"ecommerce.thumbnail","industry":"tools","hidden":true},{"n":5,"id":"ba-5","from":"grovshot","item":"generator","industry":"fashion"},{"n":6,"id":"ba-6","from":"whiteBg","item":"custom","industry":"automotive"}]}'
q "update public.home_layout set doc = '$P93'::jsonb where id = 'home'" >/dev/null
before_rows=$(q "select count(*) from content_versions where target='layout'")
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$M/0193_home_tablet_media_and_pair_bindings.sql" >/dev/null
check "ba-2 → generator/grovshot; ba-3 / ba-4 caption keys → the bound tool's; ba-6 an admin changed (custom) left alone; hidden, n, industry kept" \
  "$(q "select string_agg(e->>'id' || '=' || (e->>'item') || '/' || (e->>'from') || '/' || (e->>'n') || '/' || (e->>'industry') || coalesce(':' || (e->>'hidden'), ''), ',' order by ord) from home_layout, jsonb_array_elements(doc->'beforeAfter') with ordinality x(e, ord)")" \
  "ba-1=ecommerce.thumbnail/thumbnail/1/home_garden,ba-2=generator/grovshot/2/beauty,ba-3=retouch/retouch/3/pets,ba-4=ecommerce.thumbnail/thumbnail/4/tools:true,ba-5=generator/grovshot/5/fashion,ba-6=custom/whiteBg/6/automotive"
check "four library files (external URL, jpeg, real sizes); tablet set only on an EMPTY tablet of an IMAGE slot (video slot and an admin's own tablet untouched)" \
  "$(q "select count(*) from media_assets where external_url like 'https://grovbase.com/home-media/tablet/%' and mime = 'image/jpeg' and kind = 'image'")/$(q "select string_agg(slot_key || '=' || coalesce(a.title, s.tablet_media_id::text, '-'), ',' order by slot_key) from media_slots s left join media_assets a on a.id = s.tablet_media_id and a.external_url is not null")" \
  "4/homeMedia.promo.1=Tablet · Generator GrovShot (1350×1080),homeMedia.promo.2=-,homeMedia.promo.3=00000000-0000-0000-0000-0000000000a3,homeMedia.showcase.visual=Tablet · Gotowe zdjęcia w 3 krokach (1536×960)"
check "EN / DE subtitle twins only for a PL label the admin set (and never over an existing override)" \
  "$(q "select string_agg(key || ':' || locale || '=' || value, ',' order by key, locale) from content_overrides where locale <> 'pl'")" \
  "sellerHome.industry.beauty:de=Tierbedarf,sellerHome.industry.beauty:en=Pet supplies,sellerHome.industry.pets:de=Smartwatches,sellerHome.industry.pets:en=Wearables"
check "one layout history row, its BEFORE the exact earlier document" \
  "$(( $(q "select count(*) from content_versions where target='layout'") - before_rows ))/$(q "select (before->'doc') = '$P93'::jsonb and after->>'migration' = '0193' from content_versions where target='layout' order by created_at desc limit 1")" "1/t"
snap=$(q "select md5(string_agg(x, '|')) from (select doc::text x from home_layout union all select (select string_agg(slot_key || coalesce(tablet_media_id::text, ''), ',' order by slot_key) from media_slots) union all select (select count(*)::text from media_assets) union all select (select string_agg(key || locale || value, ',' order by key, locale) from content_overrides)) t")
"${PSQL[@]}" -c "set client_min_messages = warning;" -f "$M/0193_home_tablet_media_and_pair_bindings.sql" >/dev/null
check "a second run changes nothing and writes no history" \
  "$(q "select md5(string_agg(x, '|')) from (select doc::text x from home_layout union all select (select string_agg(slot_key || coalesce(tablet_media_id::text, ''), ',' order by slot_key) from media_slots) union all select (select count(*)::text from media_assets) union all select (select string_agg(key || locale || value, ',' order by key, locale) from content_overrides)) t")/$(( $(q "select count(*) from content_versions where target='layout'") - before_rows ))" "$snap/1"

echo
if [ "$fails" -eq 0 ]; then echo "All home layout SQL tests passed."; else echo "$fails FAILED"; exit 1; fi
