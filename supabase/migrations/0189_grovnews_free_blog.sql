-- 0189 — GROVNEWS IS A FREE PUBLIC BLOG (pre-launch, 03.12.2026).
--
-- 1. GrovNews Premium is no longer sold: the sales switch goes OFF (the app
--    also refuses any new checkout in code — GROVNEWS_PREMIUM_RETIRED). No
--    subscription, entitlement, invoice, price or Stripe object is touched;
--    the webhook keeps handling events of past subscriptions.
-- 2. /blog serves ONE kind of article per topic: every PUBLISHED GrovNews post
--    is readable by anyone at /blog/<its slug> — no second "public version"
--    has to be written. A post that already has a published public version is
--    represented by that version only (no duplicate content), and a slug a
--    public article uses wins over a post with the same slug.
--    Drafts, archived posts, future-dated posts, metadata, the e-mail summary
--    and every admin field stay out: the functions name their columns and
--    filter on status = 'PUBLISHED' and published_at <= now(). RLS on
--    grovnews_posts is unchanged (direct reads stay gated).
-- 3. Old /grovnews/<post slug> links: grovnews_public_slug_for() maps a post
--    whose public version is published to that version's slug.
-- 4. "BlogPosting" joins the allowed schema types (posts use it).
--
-- Rollback: docs/prelaunch-final-2026-12-03.md (restores the 0124 bodies;
-- sales stay off unless an admin decides otherwise).

update public.grovnews_billing set sales_enabled = false, updated_at = now() where sales_enabled;

alter table public.grovnews_public_articles drop constraint if exists grovnews_public_articles_schema_type_check;
alter table public.grovnews_public_articles add constraint grovnews_public_articles_schema_type_check
  check (schema_type in ('Article', 'NewsArticle', 'BlogPosting'));

-- Everything the blog may show, as one row set: published public articles +
-- published posts without a published public version and without a slug clash.
create or replace function public.grovnews_blog_rows()
returns table (
  kind text, slug text, title text, excerpt text, content text, cover_url text, cover_alt text,
  category_id uuid, tags text[], sources jsonb, faq jsonb, related_slugs text[],
  seo_title text, seo_description text, canonical_url text, og_title text, og_description text,
  noindex boolean, language text, schema_type text, published_at timestamptz, updated_at timestamptz,
  read_minutes integer
)
language sql
stable
security definer
set search_path = public
as $$
  select 'article', a.slug, a.title, a.excerpt, a.content, a.cover_url, a.cover_alt,
         a.category_id, a.tags, a.sources, a.faq, a.related_slugs,
         a.seo_title, a.seo_description, a.canonical_url, a.og_title, a.og_description,
         a.noindex, a.language, a.schema_type, a.published_at, a.updated_at, a.estimated_read_minutes
  from public.grovnews_public_articles a
  where a.status = 'PUBLISHED' and a.published_at <= now()
  union all
  select 'post', p.slug, p.title, p.excerpt, p.content, p.cover_url, null,
         p.category_id, p.tags, p.sources, '[]'::jsonb, '{}'::text[],
         p.seo_title, p.seo_description, null, null, null,
         false, p.language, 'BlogPosting', p.published_at, p.updated_at, p.estimated_read_minutes
  from public.grovnews_posts p
  where p.status = 'PUBLISHED' and p.published_at is not null and p.published_at <= now()
    and not exists (select 1 from public.grovnews_public_articles a
                    where a.source_grovnews_post_id = p.id and a.status = 'PUBLISHED' and a.published_at <= now())
    and not exists (select 1 from public.grovnews_public_articles a where a.slug = p.slug);
$$;
revoke all on function public.grovnews_blog_rows() from public, anon, authenticated;

create or replace function public.grovnews_public_feed(p_limit integer default 24, p_category text default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(s.card order by s.published_at desc, s.slug), '[]'::jsonb)
  from (
    select b.published_at, b.slug,
      jsonb_build_object(
        'slug', b.slug, 'title', b.title, 'excerpt', b.excerpt,
        'cover_url', b.cover_url, 'cover_alt', b.cover_alt,
        'published_at', b.published_at, 'read_minutes', b.read_minutes,
        'language', b.language,
        'category', case when c.id is null then null
                         else jsonb_build_object('slug', c.slug, 'name', c.name) end
      ) as card
    from public.grovnews_blog_rows() b
    left join public.grovnews_categories c on c.id = b.category_id and c.is_active
    where (p_category is null or c.slug = p_category)
    order by b.published_at desc, b.slug
    limit least(greatest(coalesce(p_limit, 24), 1), 100)
  ) s;
$$;

create or replace function public.grovnews_public_article(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'slug', b.slug, 'title', b.title, 'excerpt', b.excerpt, 'content', b.content,
    'cover_url', b.cover_url, 'cover_alt', b.cover_alt,
    'tags', to_jsonb(b.tags), 'sources', b.sources, 'faq', b.faq,
    'related_slugs', coalesce((
      select jsonb_agg(u.s order by u.ord)
      from unnest(b.related_slugs) with ordinality as u(s, ord)
      where exists (select 1 from public.grovnews_blog_rows() r where r.slug = u.s)
    ), '[]'::jsonb),
    'seo_title', b.seo_title, 'seo_description', b.seo_description, 'canonical_url', b.canonical_url,
    'og_title', b.og_title, 'og_description', b.og_description,
    'noindex', b.noindex, 'language', b.language, 'schema_type', b.schema_type,
    'published_at', b.published_at, 'updated_at', b.updated_at, 'read_minutes', b.read_minutes,
    'category', case when c.id is null then null
                     else jsonb_build_object('slug', c.slug, 'name', c.name) end
  )
  from public.grovnews_blog_rows() b
  left join public.grovnews_categories c on c.id = b.category_id and c.is_active
  where b.slug = p_slug
  limit 1;
$$;

create or replace function public.grovnews_public_sitemap()
returns table (slug text, last_modified timestamptz, canonical_url text)
language sql
stable
security definer
set search_path = public
as $$
  select b.slug, greatest(b.updated_at, b.published_at), b.canonical_url
  from public.grovnews_blog_rows() b
  where not b.noindex
  order by b.published_at desc
  limit 5000;
$$;

-- An old /grovnews/<slug>: the published public version of that post, if any.
create or replace function public.grovnews_public_slug_for(p_slug text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select a.slug
  from public.grovnews_posts p
  join public.grovnews_public_articles a on a.source_grovnews_post_id = p.id
  where p.slug = p_slug and p.status = 'PUBLISHED'
    and a.status = 'PUBLISHED' and a.published_at <= now()
  limit 1;
$$;

revoke all on function public.grovnews_public_feed(integer, text) from public;
revoke all on function public.grovnews_public_article(text) from public;
revoke all on function public.grovnews_public_sitemap() from public;
revoke all on function public.grovnews_public_slug_for(text) from public;
grant execute on function public.grovnews_public_feed(integer, text) to anon, authenticated;
grant execute on function public.grovnews_public_article(text) to anon, authenticated;
grant execute on function public.grovnews_public_sitemap() to anon, authenticated;
grant execute on function public.grovnews_public_slug_for(text) to anon, authenticated;
