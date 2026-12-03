#!/usr/bin/env bash
#
# GROVNEWS FREE BLOG (0189) — PROVEN ON A REAL POSTGRES: 0119 + 0124 + 0189.
# (Header below kept from grovnews4-sql-tests.sh, whose harness this reuses.)
#
# GROVNEWS STAGE 4 — THE PUBLIC SEO LAYER, PROVEN ON A REAL POSTGRES.
#
# Migrations 0119 (the premium posts, verbatim) and 0124 (the public articles,
# verbatim) are loaded next to the helpers they depend on, cut out of the
# migrations that ship them (is_admin, touch_updated_at from 0002). So a pass
# here is the SQL itself: who can read a draft, what a published article hands
# an anonymous visitor, what the sitemap lists — not a TypeScript retelling.
#
# Local harness only (DEV does not carry this schema; PROD gets a rolled-back
# dry run instead):
#
#   bash scripts/pg-harness-up.sh && npm run test:grovnews4:sql
set -euo pipefail

PGSOCK="${PGSOCK:-/tmp/pgtest}"
PGPORT="${PGPORT:-5433}"
DB=grovnewsfree
PSQL0=(psql -h "$PGSOCK" -p "$PGPORT" -U postgres -v ON_ERROR_STOP=1 -X -q -t -A)
PSQL=("${PSQL0[@]}" -d "$DB")

if ! "${PSQL0[@]}" -d postgres -c 'select 1' >/dev/null 2>&1; then
  echo "grovnews-free-sql: no harness on $PGSOCK:$PGPORT — run: bash scripts/pg-harness-up.sh" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
M=$ROOT/supabase/migrations
MIGRATION="${MIGRATION:-$M/0124_grovnews_public_articles.sql}"
for f in "$MIGRATION" "$M/0002_functions_and_triggers.sql" "$M/0119_grovnews.sql"; do
  [ -f "$f" ] || { echo "grovnews-free-sql: $f not found" >&2; exit 2; }
done

extract() { # file, function name, end marker regex
  awk -v start="^create (or replace )?function public[.]$2[(]" -v stop="$3" \
    '$0 ~ start {on=1} on {print} on && $0 ~ stop {exit}' "$1"
}
IS_ADMIN=$(extract "$M/0002_functions_and_triggers.sql" is_admin '^[$][$];')
TOUCH=$(extract "$M/0002_functions_and_triggers.sql" touch_updated_at '^[$][$];')
for v in IS_ADMIN TOUCH; do
  [ -n "${!v}" ] || { echo "grovnews-free-sql: could not extract $v" >&2; exit 2; }
done

"${PSQL0[@]}" -d postgres -c "drop database if exists $DB" >/dev/null
"${PSQL0[@]}" -d postgres -c "create database $DB" >/dev/null

fails=0
check() { # name, actual, expected
  if [ "$2" = "$3" ]; then echo "  ✓ $1"
  else echo "  ✗ $1 — got [$2], expected [$3]"; fails=$((fails+1)); fi
}
q() { "${PSQL[@]}" -c "$1"; }
# As a signed-in account (RLS and grants apply), or as an anonymous visitor.
as_user() { "${PSQL[@]}" -c "set role authenticated; set request.jwt.claim.sub = '$1'; $2"; }
as_anon() { "${PSQL[@]}" -c "set role anon; set request.jwt.claim.sub = ''; $1"; }
err_as() { "${PSQL[@]}" -c "set role $1; set request.jwt.claim.sub = '${3:-}'; $2" 2>&1 \
  | grep -oE 'permission denied|violates row-level security|duplicate key|violates check constraint' | head -1 || true; }

"${PSQL[@]}" >/dev/null <<SQL
set check_function_bodies = off;
create schema auth; create schema t;
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end \$\$;
grant usage on schema public, auth to anon, authenticated;
-- Supabase's default: new tables in public are granted to the client roles, so
-- the migration's own REVOKE is what is being tested.
alter default privileges in schema public grant all on tables to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  \$f\$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid \$f\$;
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade, role text not null default 'user');

$IS_ADMIN
$TOUCH

create function t.usr(p_email text) returns uuid language plpgsql as \$f\$
declare v uuid; begin
  insert into auth.users (email) values (p_email) returning id into v;
  insert into public.profiles (id) values (v);
  return v; end \$f\$;
SQL

"${PSQL[@]}" -f "$M/0119_grovnews.sql" >/dev/null
"${PSQL[@]}" -f "$MIGRATION" >/dev/null
# 0189 switches GrovNews Premium sales off: the one column it touches (0123's table).
q "create table public.grovnews_billing (id int primary key default 1, sales_enabled boolean not null default true, updated_at timestamptz);
   insert into public.grovnews_billing default values;" >/dev/null
"${PSQL[@]}" -f "$M/0189_grovnews_free_blog.sql" >/dev/null

ADMIN=$(q "select t.usr('admin@x.pl')"); q "update public.profiles set role = 'admin' where id = '$ADMIN'" >/dev/null
CUST=$(q "select t.usr('customer@x.pl')")
CAT=$(q "select id from public.grovnews_categories where slug = 'allegro'")
post() { # slug, status, published_at expr
  q "insert into public.grovnews_posts (slug, title, excerpt, content, status, published_at, category_id, email_summary, metadata)
     values ('$1', 'Post $1', 'Lead $1', 'Body $1', '$2', $3, '$CAT', 'MAIL-SUMMARY-9a1', '{\"secret\":\"META-77\"}') returning id"
}
P1=$(post live PUBLISHED "now() - interval '1 hour'")
post draft DRAFT null >/dev/null
post future PUBLISHED "now() + interval '1 day'" >/dev/null
P4=$(post hasversion PUBLISHED "now() - interval '2 hours'")
post clash PUBLISHED "now() - interval '3 hours'" >/dev/null
as_user "$ADMIN" "insert into public.grovnews_public_articles (slug, title, excerpt, content, status, published_at, category_id, source_grovnews_post_id)
  values ('the-version', 'Version', 'L', 'B', 'PUBLISHED', now() - interval '5 minutes', '$CAT', '$P4')" >/dev/null
as_user "$ADMIN" "insert into public.grovnews_public_articles (slug, title, excerpt, content, status, published_at, category_id)
  values ('clash', 'Article clash', 'L', 'B', 'PUBLISHED', now() - interval '5 minutes', '$CAT')" >/dev/null

echo
echo "F. THE FREE BLOG"
FEED=$(as_anon "select string_agg(e->>'slug', ',' order by e->>'slug') from jsonb_array_elements(public.grovnews_public_feed(100)) e")
check "F1 a published post is on the blog for an anonymous visitor" "$(as_anon "select public.grovnews_public_article('live')->>'title'")" "Post live"
check "F2 a draft post is not (article, feed)" "$(as_anon "select public.grovnews_public_article('draft') is null")|$(echo ",$FEED," | grep -c ',draft,' || true)" "t|0"
check "F3 a future-dated post is not public yet" "$(as_anon "select public.grovnews_public_article('future') is null")|$(echo ",$FEED," | grep -c ',future,' || true)" "t|0"
check "F4 a post with a published public version appears ONCE, as that version" \
  "$(echo ",$FEED," | grep -c ',hasversion,' || true)|$(echo ",$FEED," | grep -c ',the-version,')" "0|1"
check "F5 a slug clash: the public article wins (one entry)" "$(as_anon "select public.grovnews_public_article('clash')->>'title'")|$(echo "$FEED" | tr ',' '\n' | grep -c '^clash$')" "Article clash|1"
check "F6 the feed is exactly the published, current set" "$FEED" "clash,live,the-version"
ALL=$(as_anon "select concat(public.grovnews_public_article('live')::text, public.grovnews_public_feed(100)::text, (select string_agg(s::text, '') from public.grovnews_public_sitemap() s))")
check "F7 no e-mail summary, metadata or draft body in anything public" "$(echo "$ALL" | grep -cE 'MAIL-SUMMARY-9a1|META-77|Body draft' || true)" "0"
check "F8 a post article: BlogPosting, no canonical override, not noindex" \
  "$(as_anon "select concat(public.grovnews_public_article('live')->>'schema_type', '|', coalesce(public.grovnews_public_article('live')->>'canonical_url', 'null'), '|', public.grovnews_public_article('live')->>'noindex')")" "BlogPosting|null|false"
SITEMAP=$(as_anon "select string_agg(slug, ',' order by slug) from public.grovnews_public_sitemap()")
check "F9 the sitemap = the published set (no draft, no future, no duplicate)" "$SITEMAP" "clash,live,the-version"
check "F10 an old post slug maps to its public version; others map to nothing" \
  "$(as_anon "select public.grovnews_public_slug_for('hasversion')")|$(as_anon "select coalesce(public.grovnews_public_slug_for('live'), 'none')")|$(as_anon "select coalesce(public.grovnews_public_slug_for('draft'), 'none')")" "the-version|none|none"
check "F11 the internal row set is not callable by clients" "$(err_as anon "select * from public.grovnews_blog_rows()")|$(err_as authenticated "select * from public.grovnews_blog_rows()" "$CUST")" "permission denied|permission denied"
check "F12 posts stay closed to direct reads (RLS untouched): anon and a customer see no row" \
  "$(as_anon "select count(*) from public.grovnews_posts" 2>/dev/null || echo denied)|$(as_user "$CUST" "select count(*) from public.grovnews_posts")" "0|0"
check "F13 GrovNews Premium sales are switched off" "$(q "select sales_enabled from public.grovnews_billing")" "f"
check "F14 BlogPosting is an allowed schema type for public articles" \
  "$(as_user "$ADMIN" "update public.grovnews_public_articles set schema_type = 'BlogPosting' where slug = 'clash' returning schema_type")" "BlogPosting"
check "F15 unpublishing a post takes it off the blog at once" \
  "$(q "update public.grovnews_posts set status = 'DRAFT' where id = '$P1'" >/dev/null; as_anon "select public.grovnews_public_article('live') is null")" "t"

echo
if [ "$fails" -gt 0 ]; then echo "grovnews-free-sql: $fails FAILED"; exit 1; fi
echo "grovnews-free-sql: all passed"
