-- ════════════════════════════════════════════════════════════════════════════
-- GROVSHOT — FINAL STABILITY & VERSION CONTROL (28.11.2026)
--
-- ADDITIVE ONLY. No existing order, step, job, generation, ledger row or
-- setting is changed by this migration (the one UPDATE below runs inside the
-- worker tick, on orders that are > 26 h old and still open — none today).
--
--   1. grovshot_engine_versions — immutable engine releases: the implementation
--      id (code), the settings snapshot, the pinned knowledge version, models,
--      prompt variant, reference mode, compatibility. Exactly one Produkcyjna,
--      at most one Testowa (admins' own orders), the rest Archiwalna. v1 is
--      seeded from the LIVE settings + the ACTIVE knowledge version at the
--      moment this migration runs (on PROD: the accepted engine).
--   2. grovshot_engine_version_events — the publication history (audit).
--   3. Admin RPCs: create (snapshot of the live config), set test / publish
--      (confirmation = the version number) / archive, list. Server RPC: pick
--      (production, or the test version for an admin), get by id.
--   4. grovshot_shot_dismissals + grovshot_failed_shots / _dismiss — the
--      customer's server-side notices of shots that were not delivered
--      (persist across refresh and devices; dismissal hides the notice only).
--   5. grovshot_shot_retry_state — whether ONE missing shot can be generated
--      again with its stored prompt (and which attempt is the latest).
--   6. grovshot_shot_states — a FINISHED order's shot without a settlement row
--      reads `not_delivered` (it read `queued` forever); grovshot_run_status
--      names `expired` and `engine_unavailable`.
--   7. Stale orders: an order still open 26 h after it was created (the worker
--      drives only the last 24 h) is closed honestly by the tick — unless a
--      charge is in flight (never touched: listed for an admin instead).
--
-- ROLLBACK (manual, keeps every order):
--   select cron.schedule('grovbase-grovshot-worker', '* * * * *', 'select public.grovshot_worker_tick();');  -- unchanged name
--   re-run 0163's grovshot_worker_tick, 0162's grovshot_shot_states and grovshot_run_status;
--   drop function public.grovshot_srv_expire_stale(), public.grovshot_shot_retry_state(text, uuid, integer),
--     public.grovshot_failed_shots(uuid), public.grovshot_failed_shot_dismiss(uuid, integer, uuid),
--     public.grovshot_engine_version_pick(text), public.grovshot_engine_version_get(text, uuid),
--     public.grovshot_engine_versions_list(), public.grovshot_engine_version_create(jsonb),
--     public.grovshot_engine_version_set(uuid, text, integer, text);
--   drop table public.grovshot_shot_dismissals, public.grovshot_engine_version_events, public.grovshot_engine_versions;
--   (the app then starts orders without a release pin — deploy the previous commit first.)
-- ════════════════════════════════════════════════════════════════════════════

set local lock_timeout = '10s';

/* 1 ── engine releases ────────────────────────────────────────────────────*/
create table if not exists public.grovshot_engine_versions (
  id uuid primary key default gen_random_uuid(),
  number integer not null unique check (number between 1 and 100000),
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 4000),
  status text not null default 'test' check (status in ('production', 'test', 'archived')),
  engine_impl text not null check (engine_impl ~ '^[a-z0-9][a-z0-9.-]{2,39}$'),
  settings jsonb not null check (jsonb_typeof(settings) = 'object'),
  kb_version_id uuid not null references public.knowledge_versions(id) on delete restrict,
  kb_version integer not null,
  kb_sha256 text not null check (kb_sha256 ~ '^[0-9a-f]{64}$'),
  models jsonb not null check (jsonb_typeof(models) = 'object'),
  prompt_variant text not null check (prompt_variant in ('a', 'b', 'b_admin')),
  reference_mode text not null check (reference_mode in ('auto', 'exact', 'exact_admin')),
  compat jsonb not null default '[]'::jsonb check (jsonb_typeof(compat) = 'array'),
  config_sha256 text not null check (config_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id) on delete set null,
  published_at timestamptz,
  published_by uuid references public.profiles(id) on delete set null,
  archived_at timestamptz
);
create unique index if not exists grovshot_engine_versions_one_production on public.grovshot_engine_versions ((true)) where status = 'production';
create unique index if not exists grovshot_engine_versions_one_test on public.grovshot_engine_versions ((true)) where status = 'test';

alter table public.grovshot_engine_versions enable row level security;
drop policy if exists grovshot_engine_versions_admin_read on public.grovshot_engine_versions;
create policy grovshot_engine_versions_admin_read on public.grovshot_engine_versions for select to authenticated
  using ((select public.is_admin()));
revoke insert, update, delete, truncate on public.grovshot_engine_versions from anon, authenticated;

-- A release is a SNAPSHOT: only its status (and when / by whom it changed) moves.
create or replace function public.grovshot_engine_versions_immutable()
returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then raise exception 'grovshot_engine_version_immutable'; end if;
  if new.id <> old.id or new.number <> old.number or new.name <> old.name or new.description <> old.description
     or new.engine_impl <> old.engine_impl or new.settings <> old.settings or new.kb_version_id <> old.kb_version_id
     or new.kb_version <> old.kb_version or new.kb_sha256 <> old.kb_sha256 or new.models <> old.models
     or new.prompt_variant <> old.prompt_variant or new.reference_mode <> old.reference_mode or new.compat <> old.compat
     or new.config_sha256 <> old.config_sha256 or new.created_at <> old.created_at
     or new.created_by is distinct from old.created_by then
    raise exception 'grovshot_engine_version_immutable';
  end if;
  return new;
end $$;
drop trigger if exists grovshot_engine_versions_immutable on public.grovshot_engine_versions;
create trigger grovshot_engine_versions_immutable
  before update or delete on public.grovshot_engine_versions
  for each row execute function public.grovshot_engine_versions_immutable();

create table if not exists public.grovshot_engine_version_events (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null references public.grovshot_engine_versions(id) on delete restrict,
  action text not null check (action in ('created', 'set_test', 'published', 'rolled_back', 'archived')),
  from_version_id uuid references public.grovshot_engine_versions(id) on delete restrict,
  note text check (note is null or char_length(note) <= 2000),
  actor uuid references public.profiles(id) on delete set null,
  at timestamptz not null default now()
);
create index if not exists grovshot_engine_version_events_at on public.grovshot_engine_version_events (at desc);
alter table public.grovshot_engine_version_events enable row level security;
drop policy if exists grovshot_engine_version_events_admin_read on public.grovshot_engine_version_events;
create policy grovshot_engine_version_events_admin_read on public.grovshot_engine_version_events for select to authenticated
  using ((select public.is_admin()));
revoke insert, update, delete, truncate on public.grovshot_engine_version_events from anon, authenticated;

-- The canonical digest of what an order would run on.
create or replace function public.grovshot_engine_config_sha(p_impl text, p_settings jsonb, p_kb_sha text, p_models jsonb)
returns text
language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(convert_to(jsonb_build_object(
    'engine_impl', p_impl, 'settings', p_settings, 'kb_sha256', p_kb_sha, 'models', p_models)::text, 'UTF8'), 'sha256'), 'hex')
$$;

-- What the live config would snapshot to: settings, the active knowledge, the models.
create or replace function public.grovshot_engine_live_snapshot(p_image_model text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_settings jsonb;
  v_kb public.knowledge_versions;
begin
  select value into v_settings from public.app_settings where key = 'grovshot_shot';
  select * into v_kb from public.knowledge_versions where tool_key = 'grovshot_shot' and active;
  if v_settings is null or jsonb_typeof(v_settings) <> 'object' or v_kb.id is null or v_kb.content_sha256 is null then
    return null;
  end if;
  return jsonb_build_object(
    'settings', v_settings,
    'kb_version_id', v_kb.id, 'kb_version', v_kb.version, 'kb_sha256', v_kb.content_sha256,
    'models', jsonb_build_object(
      'card', v_settings->'models'->'card', 'plan', v_settings->'models'->'plan', 'prompt', v_settings->'models'->'prompt',
      'image', jsonb_build_object('identifier', p_image_model)),
    'prompt_variant', coalesce(v_settings->'prompt'->>'variant', 'a'),
    'reference_mode', coalesce(v_settings->'prompt'->>'references', 'auto'));
end $$;
revoke all on function public.grovshot_engine_live_snapshot(text) from public, anon, authenticated;

/* 1b ── v1 = the engine running on this database right now ─────────────────*/
do $$
declare
  s jsonb := public.grovshot_engine_live_snapshot('gemini-3-pro-image');
begin
  if exists (select 1 from public.grovshot_engine_versions) then return; end if;
  if s is null then
    raise notice 'grovshot versions: no settings or no active knowledge version here; v1 is not seeded (orders refuse engine_unconfigured).';
    return;
  end if;
  if (s->>'prompt_variant') not in ('a', 'b', 'b_admin') or (s->>'reference_mode') not in ('auto', 'exact', 'exact_admin') then
    raise notice 'grovshot versions: the live prompt settings are not recognised; v1 is not seeded.';
    return;
  end if;
  insert into public.grovshot_engine_versions (
    number, name, description, status, engine_impl, settings, kb_version_id, kb_version, kb_sha256, models,
    prompt_variant, reference_mode, compat, config_sha256, published_at)
  values (
    1, 'GrovShot 1.1 — zaakceptowana',
    'Zaakceptowany silnik produkcyjny (28.11.2026): Opus 5.5 Medium (karta, plan, prompt), Nano Banana Pro, Prompt B, Exact References, aktywna baza wiedzy — konfiguracja odczytana z bazy w chwili migracji.',
    'production', 'grovshot-lifestyle-1.1', s->'settings', (s->>'kb_version_id')::uuid, (s->>'kb_version')::integer,
    s->>'kb_sha256', s->'models', s->>'prompt_variant', s->>'reference_mode',
    '["grovshot-lifestyle-1.0", "grovshot-lifestyle-1.1"]'::jsonb,
    public.grovshot_engine_config_sha('grovshot-lifestyle-1.1', s->'settings', s->>'kb_sha256', s->'models'), now());
  insert into public.grovshot_engine_version_events (version_id, action, note)
  select id, 'published', 'v1: zaakceptowany silnik (migracja 0187)' from public.grovshot_engine_versions where number = 1;
end $$;

/* 3 ── admin and server operations ───────────────────────────────────────*/
create or replace function public.grovshot_engine_version_row(v public.grovshot_engine_versions)
returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', v.id, 'number', v.number, 'name', v.name, 'description', v.description, 'status', v.status,
    'engine_impl', v.engine_impl, 'settings', v.settings, 'kb_version_id', v.kb_version_id, 'kb_version', v.kb_version,
    'kb_sha256', v.kb_sha256, 'models', v.models, 'prompt_variant', v.prompt_variant, 'reference_mode', v.reference_mode,
    'compat', v.compat, 'config_sha256', v.config_sha256, 'created_at', v.created_at, 'published_at', v.published_at,
    'archived_at', v.archived_at)
$$;
revoke all on function public.grovshot_engine_version_row(public.grovshot_engine_versions) from public, anon, authenticated;

-- A new release = a snapshot of the LIVE config (settings + active knowledge);
-- it starts as the Testowa version (the previous test one is archived).
-- Production does not move.
create or replace function public.grovshot_engine_version_create(p_req jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_name text := btrim(coalesce(p_req->>'name', ''));
  v_desc text := btrim(coalesce(p_req->>'description', ''));
  v_impl text := btrim(coalesce(p_req->>'engine_impl', ''));
  v_image text := btrim(coalesce(p_req->>'image_model', ''));
  v_compat jsonb := coalesce(p_req->'compat', '[]'::jsonb);
  s jsonb;
  v_prev uuid;
  v_id uuid;
  v_number integer;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if char_length(v_name) not between 1 and 80 or char_length(v_desc) > 4000 then return jsonb_build_object('error', 'invalid_input'); end if;
  if v_impl !~ '^[a-z0-9][a-z0-9.-]{2,39}$' or v_image !~ '^[a-z0-9][a-z0-9.-]{2,79}$' or jsonb_typeof(v_compat) <> 'array' then
    return jsonb_build_object('error', 'invalid_input');
  end if;
  s := public.grovshot_engine_live_snapshot(v_image);
  if s is null then return jsonb_build_object('error', 'config_unavailable'); end if;
  if (s->>'prompt_variant') not in ('a', 'b', 'b_admin') or (s->>'reference_mode') not in ('auto', 'exact', 'exact_admin') then
    return jsonb_build_object('error', 'config_invalid');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('grovshot-engine-versions', 0));
  select coalesce(max(number), 0) + 1 into v_number from public.grovshot_engine_versions;
  select id into v_prev from public.grovshot_engine_versions where status = 'test';
  if v_prev is not null then
    update public.grovshot_engine_versions set status = 'archived', archived_at = now() where id = v_prev;
    insert into public.grovshot_engine_version_events (version_id, action, note, actor) values (v_prev, 'archived', 'zastąpiona nową wersją testową', auth.uid());
  end if;
  insert into public.grovshot_engine_versions (
    number, name, description, status, engine_impl, settings, kb_version_id, kb_version, kb_sha256, models,
    prompt_variant, reference_mode, compat, config_sha256, created_by)
  values (v_number, v_name, v_desc, 'test', v_impl, s->'settings', (s->>'kb_version_id')::uuid, (s->>'kb_version')::integer,
    s->>'kb_sha256', s->'models', s->>'prompt_variant', s->>'reference_mode', v_compat,
    public.grovshot_engine_config_sha(v_impl, s->'settings', s->>'kb_sha256', s->'models'), auth.uid())
  returning id into v_id;
  insert into public.grovshot_engine_version_events (version_id, action, from_version_id, actor) values (v_id, 'created', v_prev, auth.uid());
  perform public.log_activity(null, 'admin.grovshot_engine_version_created', 'grovshot_engine_version', v_id,
    jsonb_build_object('number', v_number, 'engine_impl', v_impl, 'kb_version', (s->>'kb_version')::integer), null);
  return jsonb_build_object('id', v_id, 'number', v_number);
end $$;
revoke all on function public.grovshot_engine_version_create(jsonb) from public, anon;
grant execute on function public.grovshot_engine_version_create(jsonb) to authenticated;

-- p_action: 'test' (admins' orders use it) | 'publish' (everyone's NEW orders;
-- p_confirm must be the version's number) | 'archive' (a test version only —
-- production is replaced by publishing another, never left empty).
create or replace function public.grovshot_engine_version_set(p_version_id uuid, p_action text, p_confirm integer, p_note text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v public.grovshot_engine_versions;
  v_prev public.grovshot_engine_versions;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 2000), '');
  v_event text;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  perform pg_advisory_xact_lock(hashtextextended('grovshot-engine-versions', 0));
  select * into v from public.grovshot_engine_versions where id = p_version_id for update;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if p_action = 'publish' then
    if p_confirm is distinct from v.number then return jsonb_build_object('error', 'confirmation_required'); end if;
    if v.status = 'production' then return jsonb_build_object('number', v.number, 'unchanged', true); end if;
    select * into v_prev from public.grovshot_engine_versions where status = 'production' for update;
    if v_prev.id is not null then
      update public.grovshot_engine_versions set status = 'archived', archived_at = now() where id = v_prev.id;
    end if;
    v_event := case when v.published_at is not null then 'rolled_back' else 'published' end;
    update public.grovshot_engine_versions set status = 'production', published_at = now(), published_by = auth.uid(), archived_at = null where id = v.id;
    insert into public.grovshot_engine_version_events (version_id, action, from_version_id, note, actor) values (v.id, v_event, v_prev.id, v_note, auth.uid());
    perform public.log_activity(null, 'admin.grovshot_engine_version_' || v_event, 'grovshot_engine_version', v.id,
      jsonb_build_object('number', v.number, 'from_number', v_prev.number), null);
    return jsonb_build_object('number', v.number, 'action', v_event, 'from_number', v_prev.number);
  elsif p_action = 'test' then
    if v.status = 'test' then return jsonb_build_object('number', v.number, 'unchanged', true); end if;
    if v.status = 'production' then return jsonb_build_object('error', 'is_production'); end if;
    update public.grovshot_engine_versions set status = 'archived', archived_at = now() where status = 'test';
    update public.grovshot_engine_versions set status = 'test', archived_at = null where id = v.id;
    insert into public.grovshot_engine_version_events (version_id, action, note, actor) values (v.id, 'set_test', v_note, auth.uid());
    perform public.log_activity(null, 'admin.grovshot_engine_version_set_test', 'grovshot_engine_version', v.id, jsonb_build_object('number', v.number), null);
    return jsonb_build_object('number', v.number, 'action', 'set_test');
  elsif p_action = 'archive' then
    if v.status = 'production' then return jsonb_build_object('error', 'is_production'); end if;
    if v.status = 'archived' then return jsonb_build_object('number', v.number, 'unchanged', true); end if;
    update public.grovshot_engine_versions set status = 'archived', archived_at = now() where id = v.id;
    insert into public.grovshot_engine_version_events (version_id, action, note, actor) values (v.id, 'archived', v_note, auth.uid());
    perform public.log_activity(null, 'admin.grovshot_engine_version_archived', 'grovshot_engine_version', v.id, jsonb_build_object('number', v.number), null);
    return jsonb_build_object('number', v.number, 'action', 'archived');
  end if;
  return jsonb_build_object('error', 'invalid_input');
end $$;
revoke all on function public.grovshot_engine_version_set(uuid, text, integer, text) from public, anon;
grant execute on function public.grovshot_engine_version_set(uuid, text, integer, text) to authenticated;

create or replace function public.grovshot_engine_versions_list()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return jsonb_build_object(
    'versions', coalesce((select jsonb_agg(public.grovshot_engine_version_row(v) || jsonb_build_object(
        'orders', (select count(*) from public.ai_engine_runs r
                    where r.run_kind = 'grovshot' and r.input->'release'->>'id' = v.id::text))
        order by v.number desc) from public.grovshot_engine_versions v), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'version_id', e.version_id, 'action', e.action,
        'from_version_id', e.from_version_id, 'note', e.note, 'at', e.at,
        'actor', (select coalesce(p.full_name, p.email) from public.profiles p where p.id = e.actor)) order by e.at desc)
        from (select * from public.grovshot_engine_version_events order by at desc limit 100) e), '[]'::jsonb),
    'unpinned_orders', (select count(*) from public.ai_engine_runs r
                         where r.run_kind = 'grovshot' and r.input->>'pipeline' = 'lifestyle' and not (r.input ? 'release')));
end $$;
revoke all on function public.grovshot_engine_versions_list() from public, anon;
grant execute on function public.grovshot_engine_versions_list() to authenticated;

-- The release a NEW order of the caller runs on: the Testowa version for an
-- admin (when one is set), otherwise the Produkcyjna one. Decided here, from
-- the caller's own role — a customer can never be handed a test version.
create or replace function public.grovshot_engine_version_pick(p_token text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v public.grovshot_engine_versions;
begin
  if not public.server_call_ok(p_token) then raise exception 'forbidden'; end if;
  if auth.uid() is not null and public.is_admin(auth.uid()) then
    select * into v from public.grovshot_engine_versions where status = 'test';
  end if;
  if v.id is null then
    select * into v from public.grovshot_engine_versions where status = 'production';
  end if;
  if v.id is null then return null; end if;
  return public.grovshot_engine_version_row(v);
end $$;
revoke all on function public.grovshot_engine_version_pick(text) from public;
grant execute on function public.grovshot_engine_version_pick(text) to anon, authenticated;

create or replace function public.grovshot_engine_version_get(p_token text, p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v public.grovshot_engine_versions;
begin
  if not public.server_call_ok(p_token) and not public.is_admin() then raise exception 'forbidden'; end if;
  select * into v from public.grovshot_engine_versions where id = p_id;
  if not found then return null; end if;
  return public.grovshot_engine_version_row(v);
end $$;
revoke all on function public.grovshot_engine_version_get(text, uuid) from public;
grant execute on function public.grovshot_engine_version_get(text, uuid) to anon, authenticated;

/* 4–5 ── shots that were not delivered ───────────────────────────────────*/
create table if not exists public.grovshot_shot_dismissals (
  run_id uuid not null references public.ai_engine_runs(id) on delete cascade,
  shot integer not null check (shot between 0 and 10),
  attempt_run_id uuid not null references public.ai_engine_runs(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  dismissed_at timestamptz not null default now(),
  primary key (run_id, shot, attempt_run_id)
);
alter table public.grovshot_shot_dismissals enable row level security;
drop policy if exists grovshot_shot_dismissals_own_read on public.grovshot_shot_dismissals;
create policy grovshot_shot_dismissals_own_read on public.grovshot_shot_dismissals for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));
revoke insert, update, delete, truncate on public.grovshot_shot_dismissals from anon, authenticated;

create index if not exists ai_engine_runs_grovshot_regen_src_idx on public.ai_engine_runs ((input->'regen'->>'source_run_id'))
  where run_kind = 'grovshot' and input ? 'regen';

-- The customer-facing reason of a shot that was not delivered (closed vocabulary).
create or replace function public.grovshot_miss_reason(p_code text)
returns text
language sql immutable set search_path = public as $$
  select case
    when p_code in ('no_whole_reference', 'reference_invalid_plan', 'plan_hard_violation', 'prompt_fidelity_failed',
                    'reference_missing', 'prompt_invalid', 'source_prompt_missing') then 'blocked'
    when p_code = 'safety_refused' then 'safety'
    when p_code = 'insufficient_credits' then 'insufficient_credits'
    when p_code = 'reference_changed' then 'reference_changed'
    when p_code = 'qc_rejected' then 'quality_failed'
    when p_code = 'expired' then 'expired'
    else 'unavailable' end
$$;

-- One shot of one order, every attempt at it (the order itself + its
-- regenerations of that shot): the latest attempt decides.
create or replace function public.grovshot_shot_attempts(p_source public.ai_engine_runs, p_shot integer)
returns jsonb
language sql stable security definer set search_path = public as $$
  with a as (
    select p_source.id as run_id, p_source.status, p_source.created_at, p_shot - 1 as idx
    union all
    select r.id, r.status, r.created_at, 0
      from public.ai_engine_runs r
     where r.run_kind = 'grovshot' and r.input->'regen'->>'source_run_id' = p_source.id::text
       and (r.input->'regen'->>'shot') = p_shot::text and r.user_id = p_source.user_id
  ), s as (
    select a.*, st.status as settle_status, st.error_code,
           exists (select 1 from public.ai_engine_step_runs c where c.run_id = a.run_id and c."position" = 6
                     and c.item_index between a.idx * 5 and a.idx * 5 + 4 and c.status = 'succeeded') as charge_ok,
           (select count(*) from public.ai_engine_step_runs x where x.run_id = a.run_id and x."position" = 5
              and x.item_index between a.idx * 5 and a.idx * 5 + 4 and x.status in ('succeeded', 'failed')) as calls
      from a
      left join public.ai_engine_step_runs st on st.run_id = a.run_id and st."position" = 9 and st.item_index = a.idx
  )
  select jsonb_build_object(
    'attempts', (select count(*) from s),
    'calls', (select coalesce(sum(calls), 0) from s),
    'delivered', exists (select 1 from s where settle_status = 'succeeded'),
    'in_progress', exists (select 1 from s where status in ('queued', 'running') and settle_status is null),
    'latest', (select jsonb_build_object('run_id', run_id, 'status', status, 'settle', settle_status, 'code', error_code,
                       'refunded', settle_status = 'failed' and charge_ok, 'at', created_at)
                 from s order by created_at desc limit 1))
$$;
revoke all on function public.grovshot_shot_attempts(public.ai_engine_runs, integer) from public, anon, authenticated;

-- Has the shot's stored prompt (a non-empty text, not blocked) — the only
-- thing a retry may run on.
create or replace function public.grovshot_shot_has_prompt(p_run_id uuid, p_shot integer)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.ai_engine_step_runs a, jsonb_array_elements(case when jsonb_typeof(a.output->'shots') = 'array' then a.output->'shots' else '[]'::jsonb end) e
     where a.run_id = p_run_id and a."position" = 10 and a.item_index = 30 and a.status = 'succeeded'
       and (e->>'numer') = p_shot::text
       and coalesce(e->>'blocked', '') = ''
       and char_length(btrim(coalesce(e->>'text', ''))) > 0)
$$;
revoke all on function public.grovshot_shot_has_prompt(uuid, integer) from public, anon, authenticated;

-- The retry decision for ONE missing shot (server only): may it run again on
-- its stored prompt, and which attempt is the latest (the idempotency seed —
-- two devices that see the same failure create the same single retry).
create or replace function public.grovshot_shot_retry_state(p_token text, p_run_id uuid, p_shot integer)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  r public.ai_engine_runs;
  a jsonb;
  v_reason text;
begin
  if not public.server_call_ok(p_token) then raise exception 'forbidden'; end if;
  select * into r from public.ai_engine_runs where id = p_run_id;
  if not found or r.user_id is distinct from auth.uid() or not public.is_workspace_member(r.workspace_id)
     or r.run_kind <> 'grovshot' or r.input->>'pipeline' <> 'lifestyle' or r.input ? 'regen' then
    return jsonb_build_object('state', 'not_found');
  end if;
  if p_shot is null or p_shot < 1 or p_shot > coalesce(r.expected_outputs, 0) then return jsonb_build_object('state', 'not_found'); end if;
  if r.status in ('queued', 'running') then return jsonb_build_object('state', 'order_in_progress'); end if;
  a := public.grovshot_shot_attempts(r, p_shot);
  if (a->>'in_progress')::boolean then
    return jsonb_build_object('state', 'in_progress', 'run_id', a->'latest'->>'run_id');
  end if;
  if (a->>'delivered')::boolean and (a->'latest'->>'settle') = 'succeeded' then return jsonb_build_object('state', 'delivered'); end if;
  v_reason := public.grovshot_miss_reason(coalesce(a->'latest'->>'code', nullif(r.error, ''), 'unavailable'));
  if not public.grovshot_shot_has_prompt(r.id, p_shot) then
    return jsonb_build_object('state', 'missing', 'retryable', false, 'reason', 'no_prompt', 'latest_run_id', a->'latest'->>'run_id');
  end if;
  if v_reason in ('safety', 'reference_changed') then
    return jsonb_build_object('state', 'missing', 'retryable', false, 'reason', v_reason, 'latest_run_id', a->'latest'->>'run_id');
  end if;
  return jsonb_build_object('state', 'missing', 'retryable', true, 'reason', v_reason,
    'latest_run_id', a->'latest'->>'run_id', 'attempts', (a->>'attempts')::integer);
end $$;
revoke all on function public.grovshot_shot_retry_state(text, uuid, integer) from public;
grant execute on function public.grovshot_shot_retry_state(text, uuid, integer) to anon, authenticated;

-- THE CUSTOMER'S NOTICES: every shot of the caller's own finished lifestyle
-- orders (last 30 days) whose latest attempt delivered nothing, and every
-- order that ended before a plan existed (shot 0 = the whole order) — unless
-- the caller dismissed that very attempt. Codes and numbers only.
create or replace function public.grovshot_failed_shots(p_workspace_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or p_workspace_id is null or not public.is_workspace_member(p_workspace_id) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  return jsonb_build_object('items', coalesce((
    select jsonb_agg(x order by x->>'at' desc) from (
      -- shots of orders that had a plan
      select jsonb_build_object(
          'run_id', r.id, 'shot', s.n, 'attempt_run_id', att->'latest'->>'run_id',
          'reason', public.grovshot_miss_reason(coalesce(att->'latest'->>'code', nullif(r.error, ''), 'unavailable')),
          'retryable', public.grovshot_shot_has_prompt(r.id, s.n)
                       and public.grovshot_miss_reason(coalesce(att->'latest'->>'code', nullif(r.error, ''), 'unavailable')) not in ('safety', 'reference_changed'),
          'charge', case when (att->'latest'->>'refunded')::boolean then 'refunded' else 'not_charged' end,
          'attempts', (att->>'attempts')::integer,
          'had_version', (att->>'delivered')::boolean,
          'aspect_ratio', r.input->>'aspect_ratio', 'resolution', r.input->>'resolution',
          'ordered', r.expected_outputs, 'at', att->'latest'->>'at') as x
        from public.ai_engine_runs r
        cross join lateral generate_series(1, least(greatest(coalesce(r.expected_outputs, 1), 1), 10)) s(n)
        cross join lateral (select public.grovshot_shot_attempts(r, s.n) as att) q
       where r.run_kind = 'grovshot' and r.user_id = v_uid and r.workspace_id = p_workspace_id
         and r.input->>'pipeline' = 'lifestyle' and not (r.input ? 'regen')
         and r.status not in ('queued', 'running') and r.created_at > now() - interval '30 days'
         and coalesce(r.progress->>'planned', '') ~ '^[0-9]{1,2}$'
         and not (att->>'in_progress')::boolean
         and coalesce(att->'latest'->>'settle', '') <> 'succeeded'
         and not exists (select 1 from public.grovshot_shot_dismissals d
                          where d.run_id = r.id and d.shot = s.n and d.attempt_run_id::text = att->'latest'->>'run_id')
      union all
      -- orders that ended before a plan existed: one notice, nothing to retry
      select jsonb_build_object(
          'run_id', r.id, 'shot', 0, 'attempt_run_id', r.id, 'reason', 'order_failed', 'retryable', false,
          'charge', case when coalesce(r.credits, 0) > 0 then 'charged' else 'not_charged' end, 'attempts', 1, 'had_version', false,
          'aspect_ratio', r.input->>'aspect_ratio', 'resolution', r.input->>'resolution',
          'ordered', r.expected_outputs, 'at', r.created_at)
        from public.ai_engine_runs r
       where r.run_kind = 'grovshot' and r.user_id = v_uid and r.workspace_id = p_workspace_id
         and r.input->>'pipeline' = 'lifestyle' and not (r.input ? 'regen')
         and r.status in ('failed', 'blocked') and r.created_at > now() - interval '30 days'
         and coalesce(r.progress->>'planned', '') !~ '^[0-9]{1,2}$'
         and not exists (select 1 from public.grovshot_shot_dismissals d where d.run_id = r.id and d.shot = 0 and d.attempt_run_id = r.id)
    ) t), '[]'::jsonb));
end $$;
revoke all on function public.grovshot_failed_shots(uuid) from public, anon;
grant execute on function public.grovshot_failed_shots(uuid) to authenticated;

-- Hides ONE notice (that attempt) for its owner. The order, its steps, its
-- images and its diagnostics stay exactly as they are.
create or replace function public.grovshot_failed_shot_dismiss(p_run_id uuid, p_shot integer, p_attempt_run_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.ai_engine_runs;
  a public.ai_engine_runs;
begin
  select * into r from public.ai_engine_runs where id = p_run_id;
  if not found or r.user_id is distinct from auth.uid() or not public.is_workspace_member(r.workspace_id) or r.run_kind <> 'grovshot' then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_shot is null or p_shot < 0 or p_shot > 10 then return jsonb_build_object('error', 'invalid_input'); end if;
  select * into a from public.ai_engine_runs where id = p_attempt_run_id;
  if not found or a.user_id is distinct from r.user_id
     or not (a.id = r.id or (a.input->'regen'->>'source_run_id' = r.id::text and a.input->'regen'->>'shot' = p_shot::text)) then
    return jsonb_build_object('error', 'not_found');
  end if;
  insert into public.grovshot_shot_dismissals (run_id, shot, attempt_run_id, user_id, workspace_id)
  values (r.id, p_shot, a.id, r.user_id, r.workspace_id)
  on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.grovshot_failed_shot_dismiss(uuid, integer, uuid) from public, anon;
grant execute on function public.grovshot_failed_shot_dismiss(uuid, integer, uuid) to authenticated;

/* 6 ── a finished order never shows a shot as queued ─────────────────────*/
create or replace function public.grovshot_shot_states(p_run public.ai_engine_runs)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'shot', s.n + 1,
      'state', case
                 when st.status = 'succeeded' then 'delivered'
                 when st.status = 'failed' then 'not_delivered'
                 -- 0187: the order is over and this shot was never settled.
                 when p_run.status not in ('queued', 'running') then 'not_delivered'
                 when exists (select 1 from public.ai_engine_step_runs x
                               where x.run_id = p_run.id and x."position" between 5 and 8
                                 and x.item_index between s.n * 5 and s.n * 5 + 4 and x.status = 'running') then 'working'
                 else 'queued' end,
      'reason', case when st.status = 'failed' then
                  case when st.error_code = 'qc_rejected' then 'quality_failed'
                       when st.error_code = 'insufficient_credits' then 'insufficient_credits'
                       else 'unavailable' end
                     when st.status is null and p_run.status not in ('queued', 'running') then 'unavailable' end,
      'refunded', (st.status = 'failed' or (st.status is null and p_run.status not in ('queued', 'running'))) and exists (
                    select 1 from public.ai_engine_step_runs c
                     where c.run_id = p_run.id and c."position" = 6
                       and c.item_index between s.n * 5 and s.n * 5 + 4 and c.status = 'succeeded'),
      'job_id', case when st.status = 'succeeded' and p_run.run_kind = 'grovshot'
                       and coalesce(st.output->>'job_id', '') ~ '^[0-9a-f-]{36}$'
                     then st.output->>'job_id' end
    ) order by s.n), '[]'::jsonb)
    from generate_series(0, case
           when p_run.status not in ('queued', 'running') and coalesce(p_run.progress->>'planned', '') !~ '^[0-9]{1,2}$' then -1
           else least(greatest(coalesce(case when (p_run.progress->>'planned') ~ '^[0-9]{1,2}$' then (p_run.progress->>'planned')::integer end,
                                         p_run.expected_outputs, 1), 1), 10) - 1 end) s(n)
    left join public.ai_engine_step_runs st
      on st.run_id = p_run.id and st."position" = 9 and st.item_index = s.n
$$;
revoke all on function public.grovshot_shot_states(public.ai_engine_runs) from public, anon, authenticated;

create or replace function public.grovshot_run_status(p_run_id uuid)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', r.id,
    'kind', r.run_kind,
    'status', r.status,
    'stage', public.grovshot_stage(r.progress->>'stage'),
    'error', case when r.status in ('failed', 'blocked') then
               case when r.error in ('needs_attention', 'needs_dimensions', 'blocked_input', 'plan_invalid',
                                     'prompt_unconfigured', 'config_invalid', 'analysis_unavailable', 'invocation_limit',
                                     'insufficient_credits', 'unavailable', 'analysis_limit', 'reference_changed',
                                     'model_unavailable', 'feature_unavailable', 'account_blocked', 'not_delivered',
                                     'expired', 'engine_unavailable')
                    then r.error else 'common_error' end end,
    'shots', public.grovshot_shot_states(r),
    'ordered', r.expected_outputs,
    'notes', public.grovshot_notes(r.progress),
    'credits', coalesce(r.credits, 0),
    'driving', coalesce(r.locked_until > now(), false),
    'created_at', r.created_at,
    'finished_at', r.finished_at)
  from public.ai_engine_runs r
  where r.id = p_run_id
    and r.run_kind in ('grovshot', 'grovshot_test')
    and r.user_id = auth.uid()
    and public.is_workspace_member(r.workspace_id)
$$;
revoke all on function public.grovshot_run_status(uuid) from public, anon;
grant execute on function public.grovshot_run_status(uuid) to authenticated;

/* 7 ── orders nobody can finish any more ─────────────────────────────────*/
-- An order still open 26 h after its start (the worker drives the last 24 h;
-- 2 h of grace for a page that still drives it) and with no lease. Closed as
-- `expired`: what it delivered stays (status partial, credits = what its
-- deliveries charged — the same formula as closeRun), every unsettled shot
-- then reads not_delivered (6) and gets its notice (4). An order with a
-- charge still in flight (a charge row that is open, or that succeeded for a
-- shot that has no settlement) is NEVER closed here: an admin sees it.
create or replace function public.grovshot_srv_expire_stale()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_n integer;
begin
  with c as (
    select r.id,
           (select count(*) from public.ai_engine_step_runs st where st.run_id = r.id and st."position" = 9 and st.status = 'succeeded') as delivered
      from public.ai_engine_runs r
     where r.run_kind in ('grovshot', 'grovshot_test') and r.status in ('queued', 'running')
       and r.created_at < now() - interval '26 hours'
       and (r.locked_until is null or r.locked_until < now())
       and not exists (
         select 1 from public.ai_engine_step_runs c6
          where c6.run_id = r.id and c6."position" = 6
            and (c6.status in ('running', 'pending')
                 or (c6.status = 'succeeded' and not exists (
                       select 1 from public.ai_engine_step_runs s9
                        where s9.run_id = r.id and s9."position" = 9 and s9.item_index = c6.item_index / 5))))
     for update of r skip locked
  )
  update public.ai_engine_runs r
     set status = case when c.delivered > 0 then 'partial' else 'failed' end,
         error = 'expired',
         credits = case when r.run_kind = 'grovshot_test' or c.delivered = 0 then 0
                        else round((coalesce(nullif(r.input->'quote'->>'analysis', '')::numeric, 0)
                                    + coalesce(nullif(r.input->'quote'->>'unit', '')::numeric, 0) * c.delivered) * 100) / 100 end,
         progress = coalesce(r.progress, '{}'::jsonb) || jsonb_build_object('stage', case when c.delivered > 0 then 'done' else 'failed' end,
           'notes', coalesce(case when jsonb_typeof(r.progress->'notes') = 'array' then r.progress->'notes' end, '[]'::jsonb)
                    || jsonb_build_array(jsonb_build_object('code', 'expired'))),
         locked_until = null, lease_owner = null, finished_at = now(), updated_at = now()
    from c
   where r.id = c.id
     and r.status in ('queued', 'running') and (r.locked_until is null or r.locked_until < now());
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.grovshot_srv_expire_stale() from public, anon, authenticated;

-- The minute tick: as 0163, plus the stale sweep first (cheap: an index scan
-- of open orders).
create or replace function public.grovshot_worker_tick()
returns text
language plpgsql security definer set search_path = public, vault, extensions as $$
declare
  v_url text;
  v_origin text;
  v_token text;
  v_fn text;
  v_request bigint;
  v_expired integer := 0;
begin
  begin
    v_expired := public.grovshot_srv_expire_stale();
  exception when others then
    raise warning 'grovshot worker: stale sweep failed (%)', sqlstate;
  end;
  if not exists (
    select 1 from public.ai_engine_runs r
     where r.run_kind in ('grovshot', 'grovshot_test') and r.status in ('queued', 'running')
       and (r.locked_until is null or r.locked_until < now()) and r.created_at > now() - interval '24 hours') then
    return case when v_expired > 0 then 'idle:expired=' || v_expired else 'idle' end;
  end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'grovbase.newsletter.worker_url';
  select decrypted_secret into v_token from vault.decrypted_secrets where name = 'grovbase.newsletter.worker_token';
  v_origin := substring(btrim(coalesce(v_url, '')) from '^(https://[^/]+)');
  if v_origin is null or v_token is null or btrim(v_token) = '' then return 'not_configured'; end if;
  select n.nspname || '.' || p.proname into v_fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where p.proname = 'http_post' and n.nspname in ('net', 'extensions', 'public')
   order by case n.nspname when 'net' then 0 when 'extensions' then 1 else 2 end
   limit 1;
  if v_fn is null then return 'no_pg_net'; end if;
  execute format('select %s(url := $1, headers := $2, body := $3, timeout_milliseconds := $4)', v_fn)
  into v_request
  using v_origin || '/api/grovshot/worker',
        jsonb_build_object('Content-Type', 'application/json', 'x-grovshot-token', btrim(v_token)),
        '{}'::jsonb,
        5000;
  return 'posted:' || coalesce(v_request::text, 'unknown');
end $$;
revoke all on function public.grovshot_worker_tick() from public, anon, authenticated;

-- Admin diagnostics: open orders older than 26 h that the sweep may not close.
create or replace function public.grovshot_stale_review()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'created_at', r.created_at,
                     'locked_until', r.locked_until, 'engine_version', r.engine_version) order by r.created_at)
                     from public.ai_engine_runs r
                    where r.run_kind in ('grovshot', 'grovshot_test') and r.status in ('queued', 'running')
                      and r.created_at < now() - interval '26 hours'), '[]'::jsonb);
end $$;
revoke all on function public.grovshot_stale_review() from public, anon;
grant execute on function public.grovshot_stale_review() to authenticated;
