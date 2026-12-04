-- 0191 — /home (and "/"): tool bindings fixed in the STORED layout (04.12.2026).
--
-- Three before/after tiles were bound by their place in the old default, not
-- by what they show, to tools a customer is not offered — so they were not
-- drawn at all:
--   ba-3 „Packshot”    ecommerce.context  → retouch            (Packshot)
--   ba-4 „Miniaturka”  ecommerce.packshot → ecommerce.thumbnail (Miniaturka)
--   ba-6 „Packshot”    white_bg           → retouch            (Packshot)
-- The code defaults change with it (lib/seller-home-config.ts): banner 3 →
-- retouch, the showcase → generator. Those two were never stored on PROD
-- (they follow the default); an explicit stored OLD value is dropped so the
-- new default applies, any other admin choice is kept.
--
-- PRECISE AND IDEMPOTENT: an item changes only when its id AND its old
-- binding both match (whatever an admin changed since is left alone); ids,
-- n, from, industry, order, seq, hidden flags, names and every other list are
-- untouched. Nothing is written when nothing matches (a second run is a
-- no-op). The change is a normal history row (content_versions, target
-- "layout") — the editor's „Historia” can restore the version before it.
--
-- No schema change; no grant change; no anon write.
--
-- Rollback: restore the previous version from the editor's history, or
--   update public.home_layout set doc = (select before->'doc' from public.content_versions
--     where target = 'layout' and key = 'home' and after->>'migration' = '0191' order by created_at desc limit 1)
--   where id = 'home';

do $$
declare
  v_old public.home_layout%rowtype;
  v_doc jsonb;
  v_now timestamptz := clock_timestamp();
begin
  select * into v_old from public.home_layout where id = 'home' for update;
  if not found then return; end if;  -- no row = the code default, already fixed
  v_doc := v_old.doc;

  if jsonb_typeof(v_doc->'beforeAfter') = 'array' then
    v_doc := jsonb_set(v_doc, '{beforeAfter}', (
      select coalesce(jsonb_agg(case
        when e->>'id' = 'ba-3' and e->>'item' = 'ecommerce.context'  then jsonb_set(e, '{item}', '"retouch"')
        when e->>'id' = 'ba-4' and e->>'item' = 'ecommerce.packshot' then jsonb_set(e, '{item}', '"ecommerce.thumbnail"')
        when e->>'id' = 'ba-6' and e->>'item' = 'white_bg'           then jsonb_set(e, '{item}', '"retouch"')
        else e end order by ord), '[]'::jsonb)
      from jsonb_array_elements(v_doc->'beforeAfter') with ordinality as x(e, ord)));
  end if;

  if jsonb_typeof(v_doc->'sections') = 'array' then
    v_doc := jsonb_set(v_doc, '{sections}', (
      select coalesce(jsonb_agg(case
        when s->>'id' = 'promo3'   and s->>'item' = 'ecommerce.set' then s - 'item'
        when s->>'id' = 'showcase' and s->>'item' = 'retouch'       then s - 'item'
        else s end order by ord), '[]'::jsonb)
      from jsonb_array_elements(v_doc->'sections') with ordinality as x(s, ord)));
  end if;

  if v_doc = v_old.doc then return; end if;

  update public.home_layout set doc = v_doc, updated_at = v_now where id = 'home';
  insert into public.content_versions (target, key, locale, action, before, after, created_by)
  values ('layout', 'home', null, 'save',
          jsonb_build_object('doc', v_old.doc, 'updated_at', v_old.updated_at),
          jsonb_build_object('doc', v_doc, 'updated_at', v_now, 'migration', '0191'),
          null);
end;
$$;
