-- 0193 — /home (and "/"): the four TABLET graphics and the before/after
-- captions bound by what each pair shows (04.12.2026, homepage hotfix).
--
-- DATA ONLY. No schema change, no grant change, no anon write. Every write is
-- PRECISE (only the exact old value is replaced — an admin's later choice is
-- left alone), IDEMPOTENT (a second run changes nothing) and goes into the
-- editor's history (content_versions), so „Historia” can restore the state
-- before it.
--
-- 1. Four library files (media_assets, folder „edytor-wizualny”). The bytes
--    are the delivered JPEGs, unchanged, served by the app at
--    /home-media/tablet/… (public/home-media/tablet, sha256 in the repo
--    tests). An admin swaps any of them in „Edytuj stronę” like every other
--    file; nothing in code points at these URLs.
-- 2. Their slots' TABLET file (tablet_media_id), only where none is set and
--    the slot holds an image:
--      homeMedia.promo.1          Generator GrovShot   1350 × 1080 (5:4)
--      homeMedia.promo.2          Własny prompt        1350 × 1080 (5:4)
--      homeMedia.promo.3          Packshot             1350 × 1080 (5:4)
--      homeMedia.showcase.visual  „Gotowe zdjęcia w 3 krokach” 1536 × 960 (8:5, shown whole)
--    (The media_slots trigger writes each change to content_versions with
--    action 'save'.)
-- 3. Before/after: pair 2 (cage → a lifestyle scene with a rabbit) shows a
--    GrovShot result → generator; every pair's caption key (`from`) becomes
--    its bound tool's own (thumbnail / retouch / grovshot) so PL, EN and DE
--    name the tool alike. Ids, n, industry (the subtitle), order, hidden
--    flags and media are untouched. One layout history row.
-- 4. The pairs' subtitles: the admin renamed the six industry labels in
--    Polish only (content_overrides, e.g. beauty → „Akcesoria dla
--    zwierząt”), so EN / DE still said "Beauty". Their EN / DE twins are
--    added — only where that locale has no override yet (trigger: history).
--
-- Rollback: „Historia” in the editor (per slot / layout), or
--   update public.media_slots set tablet_media_id = null where tablet_media_id in
--     (select id from public.media_assets where external_url like 'https://grovbase.com/home-media/tablet/%');
--   delete from public.content_overrides where key like 'sellerHome.industry.%' and locale in ('en','de')
--     and updated_by is null;   -- the twins this migration added (an admin's own edits carry updated_by)
--   update public.home_layout set doc = (select before->'doc' from public.content_versions
--     where target = 'layout' and key = 'home' and after->>'migration' = '0193' order by created_at desc limit 1)
--   where id = 'home';

do $$
declare
  v_old public.home_layout%rowtype;
  v_doc jsonb;
  v_now timestamptz := clock_timestamp();
begin
  perform set_config('ice.action', 'save', true);

  -- 1. the library files
  insert into public.media_assets (kind, external_url, title, mime, size_bytes, width, height, folder)
  select 'image', f.url, f.title, 'image/jpeg', f.bytes, f.w, f.h, 'edytor-wizualny'
  from (values
    ('https://grovbase.com/home-media/tablet/promo1-grovshot-1350x1080.jpeg',      'Tablet · Generator GrovShot (1350×1080)', 211894, 1350, 1080),
    ('https://grovbase.com/home-media/tablet/promo2-wlasny-prompt-1350x1080.jpeg', 'Tablet · Własny prompt (1350×1080)',      234420, 1350, 1080),
    ('https://grovbase.com/home-media/tablet/promo3-packshot-1350x1080.jpeg',      'Tablet · Packshot (1350×1080)',           225662, 1350, 1080),
    ('https://grovbase.com/home-media/tablet/showcase-3-kroki-1536x960.jpeg',      'Tablet · Gotowe zdjęcia w 3 krokach (1536×960)', 257135, 1536, 960)
  ) as f(url, title, bytes, w, h)
  where not exists (select 1 from public.media_assets a where a.external_url = f.url);

  -- 2. the slots' tablet file — only an empty tablet of an image slot
  update public.media_slots s
     set tablet_media_id = a.id, updated_at = v_now
    from (values
      ('homeMedia.promo.1',         'https://grovbase.com/home-media/tablet/promo1-grovshot-1350x1080.jpeg'),
      ('homeMedia.promo.2',         'https://grovbase.com/home-media/tablet/promo2-wlasny-prompt-1350x1080.jpeg'),
      ('homeMedia.promo.3',         'https://grovbase.com/home-media/tablet/promo3-packshot-1350x1080.jpeg'),
      ('homeMedia.showcase.visual', 'https://grovbase.com/home-media/tablet/showcase-3-kroki-1536x960.jpeg')
    ) as v(slot, url)
    join public.media_assets a on a.external_url = v.url
   where s.slot_key = v.slot
     and s.tablet_media_id is null
     and s.media_id is not null
     and s.media_type = 'image';

  -- 4. EN / DE twins of the PL subtitles (never over an existing override)
  insert into public.content_overrides (key, locale, value)
  select v.key, v.locale, v.value
  from (values
    ('sellerHome.industry.home_garden', 'en', 'Tools'),            ('sellerHome.industry.home_garden', 'de', 'Werkzeuge'),
    ('sellerHome.industry.beauty',      'en', 'Pet supplies'),     ('sellerHome.industry.beauty',      'de', 'Tierbedarf'),
    ('sellerHome.industry.pets',        'en', 'Smartwatches'),     ('sellerHome.industry.pets',        'de', 'Smartwatches'),
    ('sellerHome.industry.tools',       'en', 'Supermarket'),      ('sellerHome.industry.tools',       'de', 'Supermarkt'),
    ('sellerHome.industry.fashion',     'en', 'Health & beauty'),  ('sellerHome.industry.fashion',     'de', 'Gesundheit & Schönheit'),
    ('sellerHome.industry.automotive',  'en', 'Furnishings'),      ('sellerHome.industry.automotive',  'de', 'Einrichtung')
  ) as v(key, locale, value)
  -- only the labels an admin actually renamed in Polish, as they read now
  join public.content_overrides pl on pl.key = v.key and pl.locale = 'pl'
   and pl.value = case v.key
     when 'sellerHome.industry.home_garden' then 'Narzędzia'
     when 'sellerHome.industry.beauty'      then 'Akcesoria dla zwierząt'
     when 'sellerHome.industry.pets'        then 'Smartwatche'
     when 'sellerHome.industry.tools'       then 'Supermarket'
     when 'sellerHome.industry.fashion'     then 'Zdrowie i uroda'
     when 'sellerHome.industry.automotive'  then 'Wyposażenie' end
  where not exists (select 1 from public.content_overrides o where o.key = v.key and o.locale = v.locale);

  -- 3. before/after bindings and caption keys
  select * into v_old from public.home_layout where id = 'home' for update;
  if not found then return; end if;  -- no row = the code default, already right
  v_doc := v_old.doc;
  if jsonb_typeof(v_doc->'beforeAfter') = 'array' then
    v_doc := jsonb_set(v_doc, '{beforeAfter}', (
      select coalesce(jsonb_agg(case
        when e->>'id' = 'ba-2' and e->>'n' = '2' and e->>'item' = 'retouch' and e->>'from' = 'retouch'
          then e || '{"item": "generator", "from": "grovshot"}'::jsonb
        when e->>'id' = 'ba-3' and e->>'item' = 'retouch' and e->>'from' = 'context'
          then e || '{"from": "retouch"}'::jsonb
        when e->>'id' = 'ba-4' and e->>'item' = 'ecommerce.thumbnail' and e->>'from' = 'packshot'
          then e || '{"from": "thumbnail"}'::jsonb
        when e->>'id' = 'ba-6' and e->>'item' = 'retouch' and e->>'from' = 'whiteBg'
          then e || '{"from": "retouch"}'::jsonb
        else e end order by ord), '[]'::jsonb)
      from jsonb_array_elements(v_doc->'beforeAfter') with ordinality as x(e, ord)));
  end if;
  if v_doc = v_old.doc then return; end if;

  update public.home_layout set doc = v_doc, updated_at = v_now where id = 'home';
  insert into public.content_versions (target, key, locale, action, before, after, created_by)
  values ('layout', 'home', null, 'save',
          jsonb_build_object('doc', v_old.doc, 'updated_at', v_old.updated_at),
          jsonb_build_object('doc', v_doc, 'updated_at', v_now, 'migration', '0193'),
          null);
end;
$$;
