-- 0192 — /home promo banners: the TABLET SHAPE (04.12.2026).
--
-- media_slots.crop gains one optional key, validated by media_crop_ok() (the
-- check the column already uses, 0141 / 0186):
--   tr  a banner's tablet frame (768–1023 px): '5:4' (the default — in
--       practice never stored, absence means it) or '80:17' (the desktop's).
-- Everything else of 0186 is unchanged (x/y/zoom, m, t, pr, ov). Existing rows
-- stay valid (the function only ACCEPTS one key more). No grant changes; the
-- write path stays the editor's (lib/server/ice/actions.ts checkCrop).
--
-- Rollback: re-run 0186's media_crop_ok() after stripping the key
--   (update public.media_slots set crop = crop - 'tr' where crop ? 'tr').

create or replace function public.media_crop_ok(c jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select c is null or (
    jsonb_typeof(c) = 'object'
    and jsonb_typeof(c -> 'x') = 'number' and jsonb_typeof(c -> 'y') = 'number' and jsonb_typeof(c -> 'zoom') = 'number'
    and (c ->> 'x')::numeric between 0 and 100 and (c ->> 'y')::numeric between 0 and 100
    and (c ->> 'zoom')::numeric between 1 and 2.5
    and (c - 'x' - 'y' - 'zoom' - 'm' - 't' - 'pr' - 'tr' - 'ov') = '{}'::jsonb
    and (not (c ? 'm') or (
      jsonb_typeof(c -> 'm') = 'object'
      and jsonb_typeof(c -> 'm' -> 'x') = 'number' and jsonb_typeof(c -> 'm' -> 'y') = 'number'
      and jsonb_typeof(c -> 'm' -> 'zoom') = 'number'
      and (c -> 'm' ->> 'x')::numeric between 0 and 100 and (c -> 'm' ->> 'y')::numeric between 0 and 100
      and (c -> 'm' ->> 'zoom')::numeric between 1 and 2.5
      and ((c -> 'm') - 'x' - 'y' - 'zoom') = '{}'::jsonb))
    and (not (c ? 't') or (
      jsonb_typeof(c -> 't') = 'object'
      and jsonb_typeof(c -> 't' -> 'x') = 'number' and jsonb_typeof(c -> 't' -> 'y') = 'number'
      and jsonb_typeof(c -> 't' -> 'zoom') = 'number'
      and (c -> 't' ->> 'x')::numeric between 0 and 100 and (c -> 't' ->> 'y')::numeric between 0 and 100
      and (c -> 't' ->> 'zoom')::numeric between 1 and 2.5
      and ((c -> 't') - 'x' - 'y' - 'zoom') = '{}'::jsonb))
    and (not (c ? 'pr') or (jsonb_typeof(c -> 'pr') = 'string' and c ->> 'pr' in ('1:1', '5:4')))
    and (not (c ? 'tr') or (jsonb_typeof(c -> 'tr') = 'string' and c ->> 'tr' in ('5:4', '80:17')))
    and (not (c ? 'ov') or (
      jsonb_typeof(c -> 'ov') = 'number'
      and (c ->> 'ov')::numeric = trunc((c ->> 'ov')::numeric)
      and (c ->> 'ov')::numeric between 0 and 100))
  );
$$;
