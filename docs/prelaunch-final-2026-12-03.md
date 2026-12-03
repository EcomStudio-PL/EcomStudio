# Pre-launch final update — 03.12.2026

Scope: UI polish, GrovNews as a free blog, Library pagination, two-step regeneration.
No engine, model, prompt, adapter or pricing change. Pricing V3 (0188) untouched.

## 1. FeedbackCTA
- `components/layout/app-chrome.tsx`: the info-page branch now renders the existing
  `<FeedbackCTA />` once, at the end of `<main>` (the work-surface branch already had it).
  Exactly one per page; never in modals or editors (they render outside `<main>`).
- Tests: `test:homelayout` (F7 → 2 occurrences, one per branch), `test:infopages`.

## 2. GrovNews → free public blog
- `/blog` is the blog; `/grovnews` and `/grovnews/:slug` are 308 → `/blog` (next.config +
  page-level `permanentRedirect`; an old post slug maps to its published public version).
- Premium sales off: `GROVNEWS_PREMIUM_RETIRED` (code: quote, checkout, admin switch) +
  migration 0189 (`grovnews_billing.sales_enabled = false`). No subscription, entitlement,
  invoice, Stripe object or webhook path removed. Stripe Price of GrovNews stays active in
  Stripe (optional manual archive).
- PROD state on 03.12.2026: 0 live paid GrovNews subscriptions (2 `incomplete_expired`),
  0 open checkout sessions, 1 admin-granted entitlement. Nothing cancelled or refunded.
- 0189: published posts are readable at `/blog/<slug>` (one article per topic: a post with a
  published public version is represented by that version only); drafts / future / archived
  never leave the DB functions. `BlogPosting` schema type. RSS: `/blog/rss.xml`.
- Pipeline: `PUBLIC_BLOG_NEEDS_APPROVAL = true` (no auto-publish, no auto-send); the second
  "public version" AI generation is retired (admin can still open existing versions).
- Settings: GrovNews subscription card removed. Nav: „GrovNews” → `/blog` (public header,
  footer, app drawer, account menu, desktop popover). Blog CTA: guest „Wypróbuj za darmo”
  (register → /tools), signed in „Otwórz narzędzie” (/tools).
- Known limitation: the newsletter's GrovNews edition audience (0122) is unchanged; the
  pipeline no longer sends anything by itself.
- Tests: `test:grovnews*`, `test:grovnewsui`, `test:grovnewsfree:sql` (F1–F15).

## 3. Library pagination
- 10 / 25 (default) / 50 / 100 per page, remembered in the browser (`gb.library.pageSize`);
  Previous · page number · Next + the range on screen. A page replaces the grid.
- Server: `listGalleryItems(..., { library: true })` raises the cap to 100 for the library only
  and filters the shelf's asset type in the query (a page really holds N results). Tool
  galleries keep 20/48. Keyset cursor `created_at|id`; Next continues after the last result
  on screen → no duplicates, no skips. Filter / order / size change → page 1. Delete refills
  the page; a new result joins page 1 (newest, all) capped to the size.
- Tests: `test:librarypages` (24), `test:gallerytools`, `test:trialwm:ui` (C18 → 4 requests).

## 4. Regeneration
- `components/genv3/quick-regen.tsx`: „Wygeneruj ponownie · N kr.” → „Potwierdź · N kr.” →
  one request to the existing `/api/generations/regenerate` with the generation id only (the
  server keeps prompt, references, model, quality and charges its own price). Price =
  the image's model price from the backend (`ai_models.pricing` / quality pricing) — no
  hardcoded value. Model gone → clear message, nothing sent (no silent swap). Double click
  guarded client-side; server refuses a second live retake (`already_running`).
- The correction editor (`RegenerateModal`) stays: „Popraw z opisem lub zaznaczeniem…”.
- GrovShot keeps `ShotRegenButton` + its own endpoint; failed-shot retry („Spróbuj ponownie”)
  unchanged and distinct. Retusz / Miniaturka / Packshot galleries pass `models={[]}` → no
  plain retake, their own mechanisms unchanged.
- Phone bottom bar: 4 equal one-line cells (retake 1.5×), safe areas L/R/B, short label
  „Ponów · N kr.” → „Potwierdź · N kr.” (PL/EN/DE).
- Known limitation: the plain retake's endpoint does not take a quoted price; the server
  charges the model's current price (same as the editor did before).
- Tests: `test:quickregen` (30).

## Rollback
- Code: revert the merge commit.
- DB (0189), run as a migration only if needed:

```sql
-- ROLLBACK of 0189 (restores the 0124 public blog reads). Sales stay OFF.
begin;

-- The /blog list (optionally one category), newest first.
create or replace function public.grovnews_public_feed(p_limit integer default 24, p_category text default null)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(s.card order by s.published_at desc, s.slug), '[]'::jsonb)
  from (
    select a.published_at, a.slug,
      jsonb_build_object(
        'slug', a.slug, 'title', a.title, 'excerpt', a.excerpt,
        'cover_url', a.cover_url, 'cover_alt', a.cover_alt,
        'published_at', a.published_at, 'read_minutes', a.estimated_read_minutes,
        'language', a.language,
        'category', case when c.id is null then null
                         else jsonb_build_object('slug', c.slug, 'name', c.name) end
      ) as card
    from public.grovnews_public_articles a
    left join public.grovnews_categories c on c.id = a.category_id and c.is_active
    where a.status = 'PUBLISHED' and a.published_at <= now()
      and (p_category is null or c.slug = p_category)
    order by a.published_at desc, a.slug
    limit least(greatest(coalesce(p_limit, 24), 1), 100)
  ) s;
$$;

-- One published article by slug, or null.
create or replace function public.grovnews_public_article(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'slug', a.slug, 'title', a.title, 'excerpt', a.excerpt, 'content', a.content,
    'cover_url', a.cover_url, 'cover_alt', a.cover_alt,
    'tags', to_jsonb(a.tags), 'sources', a.sources, 'faq', a.faq,
    -- Only related articles that are themselves public, in the admin's order:
    -- the slug of a draft is not something a visitor may learn from here.
    'related_slugs', coalesce((
      select jsonb_agg(u.s order by u.ord)
      from unnest(a.related_slugs) with ordinality as u(s, ord)
      where exists (select 1 from public.grovnews_public_articles r
                    where r.slug = u.s and r.status = 'PUBLISHED' and r.published_at <= now())
    ), '[]'::jsonb),
    'seo_title', a.seo_title, 'seo_description', a.seo_description, 'canonical_url', a.canonical_url,
    'og_title', a.og_title, 'og_description', a.og_description,
    'noindex', a.noindex, 'language', a.language, 'schema_type', a.schema_type,
    'published_at', a.published_at, 'updated_at', a.updated_at, 'read_minutes', a.estimated_read_minutes,
    'category', case when c.id is null then null
                     else jsonb_build_object('slug', c.slug, 'name', c.name) end
  )
  from public.grovnews_public_articles a
  left join public.grovnews_categories c on c.id = a.category_id and c.is_active
  where a.slug = p_slug and a.status = 'PUBLISHED' and a.published_at <= now();
$$;

-- What the sitemap lists: published and indexable only.
create or replace function public.grovnews_public_sitemap()
returns table (slug text, last_modified timestamptz, canonical_url text)
language sql
stable
security definer
set search_path = public
as $$
  select a.slug, greatest(a.updated_at, a.published_at), a.canonical_url
  from public.grovnews_public_articles a
  where a.status = 'PUBLISHED' and a.published_at <= now() and not a.noindex
  order by a.published_at desc
  limit 5000;
$$;

revoke all on function public.grovnews_public_feed(integer, text) from public;
revoke all on function public.grovnews_public_article(text) from public;
revoke all on function public.grovnews_public_sitemap() from public;
grant execute on function public.grovnews_public_feed(integer, text) to anon, authenticated;
grant execute on function public.grovnews_public_article(text) to anon, authenticated;
grant execute on function public.grovnews_public_sitemap() to anon, authenticated;
drop function if exists public.grovnews_public_slug_for(text);
drop function if exists public.grovnews_blog_rows();
-- An article an admin switched to 'BlogPosting' goes back to 'Article' first:
alter table public.grovnews_public_articles drop constraint if exists grovnews_public_articles_schema_type_check;
update public.grovnews_public_articles set schema_type = 'Article' where schema_type = 'BlogPosting';
alter table public.grovnews_public_articles add constraint grovnews_public_articles_schema_type_check
  check (schema_type in ('Article', 'NewsArticle'));
commit;
```
