-- 0194 — Meta Ads: Pixel + Conversions API, behind the cookie consent
-- (05.12.2026). docs/meta-marketing-2026-12-05.md.
--
-- AN ISOLATED MARKETING MODULE. Nothing here changes how a generation runs,
-- how a payment settles or how credits move:
--   · the four triggers below are AFTER triggers that only INSERT into this
--     module's own outbox, each wrapped in an exception block — a fault in
--     marketing code can never fail the generation, signup, bonus claim or
--     payment that fired it;
--   · when the integration is OFF (the default) each trigger returns after one
--     indexed read of a one-row table;
--   · nothing leaves the database from here: the outbox is drained by the app
--     (/api/cron/meta) through token-gated functions.
--
-- CONSENT IS THE GATE, ON THE SERVER TOO. A server event (registration, trial,
-- generation, purchase) is queued for a person only as `awaiting_consent` until
-- their browser's marketing choice is linked to the account
-- (marketing_user_consent); it is sent only while that choice is "yes", is
-- cancelled the moment it becomes "no", and expires unsent after 7 days
-- without an answer. A refusal also deletes the stored attribution.
--
-- No anon write is added: every write from the app goes through a function
-- that checks the server's dispatch token (server_call_ok) or is_admin().
--
-- Rollback (the module only; nothing else depends on it):
--   select cron.unschedule('grovbase-meta-outbox');
--   drop trigger if exists meta_generation_completed on public.generation_jobs;
--   drop trigger if exists meta_payment_succeeded on public.payments;
--   drop trigger if exists meta_trial_started on public.welcome_bonus_offers;
--   drop trigger if exists meta_registration_completed on public.profiles;
--   then the meta_* / marketing_* functions and tables of this file.

create extension if not exists pgcrypto with schema extensions;

/* ── 1. configuration (one row, admin only) ─────────────────────────────── */

create table if not exists public.meta_config (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  pixel_id text not null default '' check (pixel_id = '' or pixel_id ~ '^[0-9]{5,20}$'),
  test_mode boolean not null default false,
  test_event_code text not null default '' check (test_event_code = '' or test_event_code ~ '^[A-Za-z0-9_-]{3,40}$'),
  events jsonb not null default '{}'::jsonb check (jsonb_typeof(events) = 'object'),
  -- Set by the admin action when a Conversions API token is stored in Vault
  -- (grovbase.meta.capi_token). The token itself is never in this table.
  capi_ready boolean not null default false,
  last_success_at timestamptz,
  last_error_at timestamptz,
  last_error text,
  last_test_at timestamptz,
  last_test_ok boolean,
  last_test_message text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);
insert into public.meta_config (id) values (true) on conflict (id) do nothing;

alter table public.meta_config enable row level security;
revoke all on public.meta_config from anon, authenticated;
grant select, update on public.meta_config to authenticated;
drop policy if exists meta_config_admin_read on public.meta_config;
create policy meta_config_admin_read on public.meta_config for select to authenticated using ((select public.is_admin()));
drop policy if exists meta_config_admin_write on public.meta_config;
create policy meta_config_admin_write on public.meta_config for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- One event switched on? Unknown keys default to ON, so a stored row from
-- before a new event existed does not silently drop it.
create or replace function public.meta_event_on(c public.meta_config, p_key text)
returns boolean language sql immutable as $$
  select coalesce((c.events->>p_key)::boolean, true);
$$;
revoke all on function public.meta_event_on(public.meta_config, text) from public, anon, authenticated;

-- What a browser may know: the Pixel id and which browser events are on.
-- Null while off, in test mode (test mode is server-only — see docs), or
-- without a Pixel id. The id is public by nature (it is in every page that
-- loads a Pixel).
create or replace function public.meta_public_config()
returns jsonb language sql stable security definer set search_path = public as $$
  select case when c.enabled and c.pixel_id <> '' and not c.test_mode then
    jsonb_build_object(
      'pixel_id', c.pixel_id,
      'page_view', public.meta_event_on(c, 'PageView'),
      'view_content', public.meta_event_on(c, 'ViewContent'))
  end
  from public.meta_config c where c.id;
$$;
revoke all on function public.meta_public_config() from public;
grant execute on function public.meta_public_config() to anon, authenticated;

/* ── 2. consent: the proof log and each account's current choice ────────── */

create table if not exists public.marketing_consent_log (
  id bigint generated always as identity primary key,
  consent_id uuid not null,
  user_id uuid references public.profiles(id) on delete set null,
  analytics boolean not null,
  marketing boolean not null,
  version text not null check (char_length(version) between 1 and 32),
  source text not null check (source in ('banner', 'settings')),
  created_at timestamptz not null default now()
);
create index if not exists marketing_consent_log_consent_idx on public.marketing_consent_log (consent_id, created_at desc);
alter table public.marketing_consent_log enable row level security;
revoke all on public.marketing_consent_log from anon, authenticated;
grant select on public.marketing_consent_log to authenticated;
drop policy if exists marketing_consent_log_admin_read on public.marketing_consent_log;
create policy marketing_consent_log_admin_read on public.marketing_consent_log for select to authenticated using ((select public.is_admin()));

create table if not exists public.marketing_user_consent (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  consent_id uuid not null,
  analytics boolean not null,
  marketing boolean not null,
  version text not null,
  updated_at timestamptz not null default now()
);
alter table public.marketing_user_consent enable row level security;
revoke all on public.marketing_user_consent from anon, authenticated;

-- Attribution for later conversions (a purchase weeks after the ad click).
-- Kept ONLY while the account's marketing consent is "yes"; deleted on a
-- refusal and 180 days after the last update.
create table if not exists public.meta_attribution (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  fbp text check (fbp is null or char_length(fbp) <= 120),
  fbc text check (fbc is null or char_length(fbc) <= 400),
  utm jsonb not null default '{}'::jsonb,
  landing_path text check (landing_path is null or char_length(landing_path) <= 300),
  first_seen_at timestamptz not null default now(),
  ip text check (ip is null or char_length(ip) <= 64),
  ua text check (ua is null or char_length(ua) <= 512),
  updated_at timestamptz not null default now()
);
alter table public.meta_attribution enable row level security;
revoke all on public.meta_attribution from anon, authenticated;

/* ── 3. the outbox (also the admin's diagnostics, 14-day retention) ─────── */

create table if not exists public.meta_event_outbox (
  id uuid primary key default gen_random_uuid(),
  -- Meta's deduplication key, and ours: one row per business fact.
  event_id text not null unique check (char_length(event_id) between 3 and 120),
  event_name text not null check (event_name in ('PageView', 'ViewContent', 'CompleteRegistration', 'StartTrial',
    'FirstGeneration', 'GenerationCompleted', 'InitiateCheckout', 'Subscribe', 'Purchase')),
  channel text not null default 'capi' check (channel in ('capi', 'pixel', 'pixel+capi')),
  user_id uuid references public.profiles(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete set null,
  consent_id uuid,
  path text check (path is null or char_length(path) <= 300),
  custom_data jsonb not null default '{}'::jsonb,
  action_source text not null default 'website' check (action_source in ('website', 'system_generated')),
  -- Browser context of an anonymous event (ip, user agent, _fbp, _fbc), needed
  -- to send it. Wiped as soon as the row is final. Never shown in the panel.
  ctx jsonb,
  status text not null default 'pending' check (status in
    ('pending', 'awaiting_consent', 'sending', 'sent', 'browser', 'failed', 'cancelled', 'expired')),
  test boolean not null default false,
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text check (last_error is null or char_length(last_error) <= 200),
  event_time timestamptz not null default now(),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists meta_event_outbox_due_idx on public.meta_event_outbox (next_attempt_at) where status in ('pending', 'sending');
create index if not exists meta_event_outbox_user_idx on public.meta_event_outbox (user_id) where status in ('pending', 'awaiting_consent', 'sending');
create index if not exists meta_event_outbox_consent_idx on public.meta_event_outbox (consent_id) where status in ('pending', 'sending');
create index if not exists meta_event_outbox_created_idx on public.meta_event_outbox (created_at desc);
alter table public.meta_event_outbox enable row level security;
revoke all on public.meta_event_outbox from anon, authenticated;
-- The panel reads the safe columns only (ctx and custom_data stay server-side).
grant select (id, event_name, channel, status, test, attempts, last_error, event_time, sent_at, created_at)
  on public.meta_event_outbox to authenticated;
drop policy if exists meta_event_outbox_admin_read on public.meta_event_outbox;
create policy meta_event_outbox_admin_read on public.meta_event_outbox for select to authenticated using ((select public.is_admin()));

/* ── 4. queueing a server event (internal — not callable by clients) ────── */

create or replace function public.meta_enqueue(
  p_event text, p_event_id text, p_user uuid, p_workspace uuid, p_custom jsonb, p_path text,
  p_action_source text default 'website', p_toggle text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  c public.meta_config;
  v_consent boolean;
begin
  select * into c from public.meta_config where id;
  if not found or not c.enabled or c.pixel_id = '' or not c.capi_ready then return; end if;
  if not public.meta_event_on(c, coalesce(p_toggle, p_event)) then return; end if;
  if p_user is null then return; end if;
  -- Staff and internal / test workspaces never reach the ad account.
  if exists (select 1 from public.profiles p where p.id = p_user and p.role = 'admin') then return; end if;
  if p_workspace is not null and public.finance_is_internal(p_workspace) then return; end if;
  select m.marketing into v_consent from public.marketing_user_consent m where m.user_id = p_user;
  if v_consent is false then return; end if;  -- refused: nothing is even queued
  insert into public.meta_event_outbox (event_id, event_name, channel, user_id, workspace_id, path, custom_data,
                                        action_source, status, test)
  values (p_event_id, p_event, 'capi', p_user, p_workspace, left(p_path, 300), coalesce(p_custom, '{}'::jsonb),
          p_action_source, case when v_consent then 'pending' else 'awaiting_consent' end,
          c.test_mode and c.test_event_code <> '')
  on conflict (event_id) do nothing;
end $$;
revoke all on function public.meta_enqueue(text, text, uuid, uuid, jsonb, text, text, text) from public, anon, authenticated;

/* ── 5. the four triggers ───────────────────────────────────────────────── */

-- A successful generation (every image tool ends in generation_jobs with
-- status 'completed'; a failed one never does). Only the tool's id is sent.
create or replace function public.meta_on_generation_job()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_user uuid;
  v_tool text;
  v_path text;
begin
  if new.status is distinct from 'completed' then return new; end if;
  if tg_op = 'UPDATE' and old.status is not distinct from 'completed' then return new; end if;
  begin
    if not exists (select 1 from public.meta_config c where c.id and c.enabled) then return new; end if;
    v_user := coalesce(new.user_id, (select w.owner_id from public.workspaces w where w.id = new.workspace_id));
    v_tool := case
      when new.tool_mode = 'prompts' or new.tool_mode like 'grovshot%' then 'grovshot'
      when new.tool_mode = 'generator' then 'custom_prompt'
      when new.tool_mode = 'retouch' then 'packshot'
      when new.tool_mode = 'ecommerce_thumbnail' then 'thumbnail'
      else 'other' end;
    v_path := case v_tool when 'grovshot' then '/prompts' when 'custom_prompt' then '/generator'
      when 'packshot' then '/narzedzia/packshot' when 'thumbnail' then '/k/ecommerce/thumbnail' else '/home' end;
    perform public.meta_enqueue('GenerationCompleted', 'gen:' || new.id, v_user, new.workspace_id,
      jsonb_build_object('tool', v_tool), v_path);
    -- The first one ever: no other completed job of this person. Two jobs
    -- finishing at once both pass this check; the event id lets only one in.
    if not exists (select 1 from public.generation_jobs j
                    where j.workspace_id = new.workspace_id and j.id <> new.id and j.status = 'completed'
                      and coalesce(j.user_id, v_user) = v_user) then
      perform public.meta_enqueue('FirstGeneration', 'firstgen:' || v_user, v_user, new.workspace_id,
        jsonb_build_object('tool', v_tool), v_path);
    end if;
  exception when others then
    raise warning 'meta_on_generation_job: %', sqlstate;
  end;
  return new;
end $$;
revoke all on function public.meta_on_generation_job() from public, anon, authenticated;
drop trigger if exists meta_generation_completed on public.generation_jobs;
create trigger meta_generation_completed after insert or update of status on public.generation_jobs
  for each row execute function public.meta_on_generation_job();

-- A CONFIRMED Stripe payment: the settlement inserts the payments row with
-- status 'succeeded' exactly once per invoice / PaymentIntent (a replayed
-- webhook never inserts again), so Purchase follows the money, never a page.
-- Free (0) and test-mode payments are not purchases.
create or replace function public.meta_on_payment()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_user uuid;
  v_type text;
  v_plan text;
  v_custom jsonb;
  v_reason text;
begin
  if new.status is distinct from 'succeeded' then return new; end if;
  if tg_op = 'UPDATE' and old.status is not distinct from 'succeeded' then return new; end if;
  begin
    if not exists (select 1 from public.meta_config c where c.id and c.enabled) then return new; end if;
    if coalesce(new.provider, '') <> 'stripe' or coalesce(new.amount_cents, 0) <= 0
       or new.kind is null then return new; end if;
    -- Stripe TEST MODE is never a conversion. The payment row carries no mode;
    -- the Customer it was paid by does (stripe_customers.livemode, written by
    -- stripe_link_customer from the keys in use). Unknown = not live.
    if not coalesce(
         (select sc.livemode from public.stripe_customers sc where sc.stripe_customer_id = new.stripe_customer_id),
         (select sc.livemode from public.stripe_customers sc where sc.workspace_id = new.workspace_id),
         false) then return new; end if;
    v_user := (select w.owner_id from public.workspaces w where w.id = new.workspace_id);
    v_reason := new.metadata->>'billing_reason';
    v_type := case
      when new.kind in ('credit_pack', 'custom_credits') then 'topup'
      when v_reason = 'subscription_cycle' then 'subscription_renewal'
      when v_reason = 'subscription_update' then 'plan_change'
      else 'subscription_first' end;
    v_plan := (select sp.slug from public.subscription_plans sp where sp.id = new.plan_id);
    v_custom := jsonb_strip_nulls(jsonb_build_object(
      'value', round(new.amount_cents::numeric / 100, 2),
      'currency', upper(new.currency),
      'purchase_type', v_type,
      'content_type', 'product',
      'content_ids', jsonb_build_array(case when v_type = 'topup' then 'topup' else coalesce(v_plan, 'plan') end),
      'plan', case when v_type = 'topup' then null else v_plan end,
      'billing_period', new.billing_period));
    -- Renewals are charged by Stripe on its schedule, not done on the site:
    -- their own switch, and sent as system_generated.
    perform public.meta_enqueue('Purchase', 'purchase:' || new.id, v_user, new.workspace_id, v_custom, '/checkout',
      case when v_type = 'subscription_renewal' then 'system_generated' else 'website' end,
      case when v_type = 'subscription_renewal' then 'PurchaseRenewal' else 'Purchase' end);
    -- The first PAID subscription of this workspace, once.
    if new.kind = 'subscription' and v_type <> 'subscription_renewal'
       and not exists (select 1 from public.payments p where p.workspace_id = new.workspace_id and p.id <> new.id
                          and p.kind = 'subscription' and p.status = 'succeeded' and p.amount_cents > 0) then
      perform public.meta_enqueue('Subscribe', 'subscribe:' || new.workspace_id, v_user, new.workspace_id,
        jsonb_strip_nulls(jsonb_build_object('value', v_custom->'value', 'currency', v_custom->'currency',
          'plan', v_plan, 'billing_period', new.billing_period)), '/checkout');
    end if;
  exception when others then
    raise warning 'meta_on_payment: %', sqlstate;
  end;
  return new;
end $$;
revoke all on function public.meta_on_payment() from public, anon, authenticated;
drop trigger if exists meta_payment_succeeded on public.payments;
create trigger meta_payment_succeeded after insert or update of status on public.payments
  for each row execute function public.meta_on_payment();

-- The free start credits actually granted (the welcome bonus claimed, with
-- its ledger entry).
create or replace function public.meta_on_trial()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status::text <> 'CLAIMED' or new.credit_transaction_id is null then return new; end if;
  if tg_op = 'UPDATE' and old.status::text = 'CLAIMED' then return new; end if;
  begin
    if not exists (select 1 from public.meta_config c where c.id and c.enabled) then return new; end if;
    perform public.meta_enqueue('StartTrial', 'trial:' || new.id, new.user_id,
      (select w.id from public.workspaces w where w.owner_id = new.user_id order by w.created_at limit 1),
      jsonb_build_object('value', 0, 'currency', 'USD', 'credits', new.reward_amount), '/home');
  exception when others then
    raise warning 'meta_on_trial: %', sqlstate;
  end;
  return new;
end $$;
revoke all on function public.meta_on_trial() from public, anon, authenticated;
drop trigger if exists meta_trial_started on public.welcome_bonus_offers;
create trigger meta_trial_started after insert or update of status on public.welcome_bonus_offers
  for each row execute function public.meta_on_trial();

-- A created account. Queued as awaiting_consent: it is sent only once the
-- person's browser choice is linked to the account (after their first
-- sign-in), so an account that is never confirmed is never reported.
create or replace function public.meta_on_registration()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if not exists (select 1 from public.meta_config c where c.id and c.enabled) then return new; end if;
    perform public.meta_enqueue('CompleteRegistration', 'reg:' || new.id, new.id, null,
      jsonb_build_object('status', 'completed'), '/');
  exception when others then
    raise warning 'meta_on_registration: %', sqlstate;
  end;
  return new;
end $$;
revoke all on function public.meta_on_registration() from public, anon, authenticated;
drop trigger if exists meta_registration_completed on public.profiles;
create trigger meta_registration_completed after insert on public.profiles
  for each row execute function public.meta_on_registration();

/* ── 6. server functions (dispatch token) ───────────────────────────────── */

-- A consent decision: logged as proof, linked to the signed-in account, and
-- applied to everything waiting. A refusal cancels queued events of that
-- browser and account and deletes the account's attribution.
create or replace function public.meta_consent_apply(
  p_token text, p_consent_id uuid, p_user uuid, p_analytics boolean, p_marketing boolean,
  p_version text, p_source text, p_attr jsonb, p_log boolean
) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.server_call_ok(p_token) then raise exception 'forbidden'; end if;
  if p_consent_id is null or p_analytics is null or p_marketing is null then return 'invalid'; end if;
  if p_log then
    insert into public.marketing_consent_log (consent_id, user_id, analytics, marketing, version, source)
    values (p_consent_id, p_user, p_analytics, p_marketing, left(coalesce(p_version, '?'), 32),
            case when p_source = 'settings' then 'settings' else 'banner' end);
  end if;
  if not p_marketing then
    update public.meta_event_outbox set status = 'cancelled', ctx = null
     where consent_id = p_consent_id and status in ('pending', 'sending');
  end if;
  if p_user is null then return 'ok'; end if;

  insert into public.marketing_user_consent (user_id, consent_id, analytics, marketing, version, updated_at)
  values (p_user, p_consent_id, p_analytics, p_marketing, left(coalesce(p_version, '?'), 32), now())
  on conflict (user_id) do update set consent_id = excluded.consent_id, analytics = excluded.analytics,
    marketing = excluded.marketing, version = excluded.version, updated_at = now();

  if p_marketing then
    update public.meta_event_outbox set status = 'pending', next_attempt_at = now()
     where user_id = p_user and status = 'awaiting_consent';
    perform public.meta_attribution_touch(p_user, p_attr);
  else
    update public.meta_event_outbox set status = 'cancelled', ctx = null
     where user_id = p_user and status in ('pending', 'awaiting_consent', 'sending');
    delete from public.meta_attribution where user_id = p_user;
  end if;
  return 'ok';
end $$;

-- Attribution upsert (internal). First touch (UTM, landing page) is kept; the
-- browser identifiers are the latest seen.
create or replace function public.meta_attribution_touch(p_user uuid, p_attr jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  a jsonb := coalesce(p_attr, '{}'::jsonb);
begin
  if p_user is null or a = '{}'::jsonb then return; end if;
  insert into public.meta_attribution (user_id, fbp, fbc, utm, landing_path, ip, ua)
  values (p_user, left(nullif(a->>'fbp', ''), 120), left(nullif(a->>'fbc', ''), 400),
          case when jsonb_typeof(a->'utm') = 'object' then a->'utm' else '{}'::jsonb end,
          left(nullif(a->>'landing', ''), 300), left(nullif(a->>'ip', ''), 64), left(nullif(a->>'ua', ''), 512))
  on conflict (user_id) do update set
    fbp = coalesce(excluded.fbp, meta_attribution.fbp),
    fbc = coalesce(excluded.fbc, meta_attribution.fbc),
    utm = case when meta_attribution.utm = '{}'::jsonb then excluded.utm else meta_attribution.utm end,
    landing_path = coalesce(meta_attribution.landing_path, excluded.landing_path),
    ip = coalesce(excluded.ip, meta_attribution.ip),
    ua = coalesce(excluded.ua, meta_attribution.ua),
    updated_at = now();
end $$;
revoke all on function public.meta_attribution_touch(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.meta_consent_apply(text, uuid, uuid, boolean, boolean, text, text, jsonb, boolean) from public;
grant execute on function public.meta_consent_apply(text, uuid, uuid, boolean, boolean, text, text, jsonb, boolean) to anon, authenticated;

-- An event the app itself reports: a browser event relayed for the
-- Conversions API (PageView / ViewContent — the route has already checked the
-- visitor's marketing consent cookie), or InitiateCheckout from the checkout
-- action. Returns what happened, as a code.
create or replace function public.meta_relay_enqueue(
  p_token text, p_event text, p_event_id text, p_user uuid, p_workspace uuid, p_consent_id uuid,
  p_path text, p_custom jsonb, p_ctx jsonb, p_browser boolean
) returns text
language plpgsql security definer set search_path = public as $$
declare
  c public.meta_config;
  v_consent boolean;
begin
  if not public.server_call_ok(p_token) then raise exception 'forbidden'; end if;
  if p_event not in ('PageView', 'ViewContent', 'InitiateCheckout') then return 'invalid_event'; end if;
  select * into c from public.meta_config where id;
  if not found or not c.enabled or c.pixel_id = '' then return 'disabled'; end if;
  if not public.meta_event_on(c, p_event) then return 'event_off'; end if;
  if p_user is not null and exists (select 1 from public.profiles p where p.id = p_user and p.role = 'admin') then
    return 'excluded';
  end if;
  if p_workspace is not null and public.finance_is_internal(p_workspace) then return 'excluded'; end if;
  if p_user is not null then
    select m.marketing into v_consent from public.marketing_user_consent m where m.user_id = p_user;
    if v_consent is true then perform public.meta_attribution_touch(p_user, p_ctx); end if;
  end if;
  insert into public.meta_event_outbox (event_id, event_name, channel, user_id, workspace_id, consent_id, path,
                                        custom_data, ctx, status, test, sent_at)
  values (p_event_id, p_event,
          case when not c.capi_ready then 'pixel' when p_browser then 'pixel+capi' else 'capi' end,
          p_user, p_workspace, p_consent_id, left(p_path, 300), coalesce(p_custom, '{}'::jsonb),
          case when c.capi_ready then p_ctx end,
          case when c.capi_ready then 'pending' else 'browser' end,
          c.test_mode and c.test_event_code <> '',
          case when c.capi_ready then null else now() end)
  on conflict (event_id) do nothing;
  if not found then return 'duplicate'; end if;
  return case when c.capi_ready then 'queued' else 'pixel_only' end;
end $$;
revoke all on function public.meta_relay_enqueue(text, text, text, uuid, uuid, uuid, text, jsonb, jsonb, boolean) from public;
grant execute on function public.meta_relay_enqueue(text, text, text, uuid, uuid, uuid, text, jsonb, jsonb, boolean) to anon, authenticated;

-- Take due rows for sending (a 10-minute lease, so a crashed run is retried
-- and two runs never take the same row). The person's data is resolved HERE,
-- at send time: a consent withdrawn since the event cancels it, and the
-- e-mail leaves the database only as a SHA-256 hash.
create or replace function public.meta_outbox_claim(p_token text, p_limit int)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c public.meta_config;
  v_out jsonb;
begin
  if not public.server_call_ok(p_token) then raise exception 'forbidden'; end if;
  select * into c from public.meta_config where id;
  if not found or not c.enabled or c.pixel_id = '' or not c.capi_ready then
    return jsonb_build_object('config', null, 'events', '[]'::jsonb);
  end if;
  -- A person's event with no "yes" on record any more is cancelled, never sent.
  update public.meta_event_outbox o set status = 'cancelled', ctx = null
   where o.status in ('pending', 'sending') and o.next_attempt_at <= now() and o.user_id is not null
     and o.consent_id is null
     and not exists (select 1 from public.marketing_user_consent m where m.user_id = o.user_id and m.marketing);

  with due as (
    select o.id from public.meta_event_outbox o
     where o.status in ('pending', 'sending') and o.next_attempt_at <= now()
     order by o.next_attempt_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))
     for update skip locked
  ), taken as (
    update public.meta_event_outbox o set status = 'sending', attempts = o.attempts + 1,
           next_attempt_at = now() + interval '10 minutes'
      from due where o.id = due.id
    returning o.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'event_id', t.event_id, 'event_name', t.event_name, 'event_time', extract(epoch from t.event_time)::bigint,
    'path', t.path, 'custom_data', t.custom_data, 'action_source', t.action_source, 'test', t.test, 'attempts', t.attempts,
    'em', (select encode(digest(lower(btrim(p.email)), 'sha256'), 'hex') from public.profiles p
            where p.id = t.user_id and p.email is not null and btrim(p.email) <> ''),
    'external_id', case when t.user_id is not null then encode(digest(t.user_id::text, 'sha256'), 'hex') end,
    'fbp', coalesce(t.ctx->>'fbp', a.fbp), 'fbc', coalesce(t.ctx->>'fbc', a.fbc),
    'ip', coalesce(t.ctx->>'ip', a.ip), 'ua', coalesce(t.ctx->>'ua', a.ua))), '[]'::jsonb)
    into v_out
    from taken t left join public.meta_attribution a on a.user_id = t.user_id;

  return jsonb_build_object(
    'config', jsonb_build_object('pixel_id', c.pixel_id,
      'test_event_code', case when c.test_mode and c.test_event_code <> '' then c.test_event_code end),
    'events', v_out);
end $$;
revoke all on function public.meta_outbox_claim(text, int) from public;
grant execute on function public.meta_outbox_claim(text, int) to anon, authenticated;

-- What Meta answered, per row: sent, or a SAFE error code (never a payload).
-- Retryable errors back off 1 min → 5 min → 30 min → 2 h; the 5th attempt is final.
create or replace function public.meta_outbox_done(p_token text, p_results jsonb)
returns int
language plpgsql security definer set search_path = public as $$
declare
  r jsonb;
  v_n int := 0;
  v_ok boolean := false;
  v_err text;
begin
  if not public.server_call_ok(p_token) then raise exception 'forbidden'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
    if (r->>'ok')::boolean then
      update public.meta_event_outbox set status = 'sent', sent_at = now(), ctx = null, last_error = null
       where id = (r->>'id')::uuid and status = 'sending';
      v_ok := true;
    else
      v_err := left(coalesce(r->>'error', 'error'), 200);
      update public.meta_event_outbox o set
        status = case when coalesce((r->>'retryable')::boolean, false) and o.attempts < 5 then 'pending' else 'failed' end,
        next_attempt_at = now() + case o.attempts when 1 then interval '1 minute' when 2 then interval '5 minutes'
                                    when 3 then interval '30 minutes' else interval '2 hours' end,
        ctx = case when coalesce((r->>'retryable')::boolean, false) and o.attempts < 5 then o.ctx end,
        last_error = v_err
       where o.id = (r->>'id')::uuid and o.status = 'sending';
      update public.meta_config set last_error = v_err, last_error_at = now() where id;
    end if;
    v_n := v_n + 1;
  end loop;
  if v_ok then update public.meta_config set last_success_at = now() where id; end if;
  return v_n;
end $$;
revoke all on function public.meta_outbox_done(text, jsonb) from public;
grant execute on function public.meta_outbox_done(text, jsonb) to anon, authenticated;

-- Housekeeping (internal; run by the cron tick): unanswered consent expires
-- after 7 days, the browser context goes with a final row, diagnostics keep
-- 14 days, attribution 180 days since its last update.
create or replace function public.meta_maintain()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_expired int;
  v_deleted int;
  v_attr int;
begin
  update public.meta_event_outbox set status = 'expired', ctx = null
   where status = 'awaiting_consent' and created_at < now() - interval '7 days';
  get diagnostics v_expired = row_count;
  update public.meta_event_outbox set ctx = null
   where ctx is not null and status in ('sent', 'browser', 'failed', 'cancelled', 'expired');
  delete from public.meta_event_outbox where created_at < now() - interval '14 days';
  get diagnostics v_deleted = row_count;
  delete from public.meta_attribution where updated_at < now() - interval '180 days';
  get diagnostics v_attr = row_count;
  return jsonb_build_object('expired', v_expired, 'deleted', v_deleted, 'attribution_deleted', v_attr);
end $$;
revoke all on function public.meta_maintain() from public, anon, authenticated;

/* ── 7. scheduler: pg_cron → housekeeping, and a wake of /api/cron/meta only
        when something is due (the same worker URL + token as 0180) ──────── */

create or replace function public.meta_cron_tick()
returns text
language plpgsql security definer set search_path = public, vault, extensions as $$
declare
  v_base text;
  v_token text;
  v_fn text;
  v_request bigint;
begin
  perform public.meta_maintain();
  if not exists (select 1 from public.meta_config c where c.id and c.enabled and c.capi_ready) then return 'disabled'; end if;
  if not exists (select 1 from public.meta_event_outbox where status in ('pending', 'sending') and next_attempt_at <= now()) then
    return 'idle';
  end if;
  select decrypted_secret into v_base from vault.decrypted_secrets where name = 'grovbase.newsletter.worker_url';
  select decrypted_secret into v_token from vault.decrypted_secrets where name = 'grovbase.newsletter.worker_token';
  if v_base is null or v_base !~ '^https://[^/]+' or v_token is null or btrim(v_token) = '' then return 'not_configured'; end if;
  select n.nspname || '.' || p.proname into v_fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where p.proname = 'http_post' and n.nspname in ('net', 'extensions', 'public')
   order by case n.nspname when 'net' then 0 when 'extensions' then 1 else 2 end
   limit 1;
  if v_fn is null then return 'no_pg_net'; end if;
  execute format('select %s(url := $1, headers := $2, body := $3, timeout_milliseconds := $4)', v_fn)
    into v_request
    using substring(v_base from '^(https://[^/]+)') || '/api/cron/meta',
          jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || btrim(v_token)),
          '{}'::jsonb,
          30000;
  return 'posted:' || coalesce(v_request::text, '?');
end $$;
revoke all on function public.meta_cron_tick() from public, anon, authenticated;

do $$
declare
  v_existing integer;
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    raise notice 'meta: pg_cron is absent; schedule meta_cron_tick() by other means.';
    return;
  end if;
  execute 'select count(*) from cron.job where jobname = $1' into v_existing using 'grovbase-meta-outbox';
  if v_existing > 0 then execute 'select cron.unschedule($1)' using 'grovbase-meta-outbox'; end if;
  execute 'select cron.schedule($1, $2, $3)'
    using 'grovbase-meta-outbox', '*/5 * * * *', 'select public.meta_cron_tick();';
end $$;

comment on table public.meta_config is
  'Meta Ads (0194): Pixel id, test mode, per-event switches. The Conversions API token is in Vault (grovbase.meta.capi_token), never here. Off by default. Admin only.';
comment on table public.meta_event_outbox is
  'Meta Ads (0194): one row per marketing event (event_id = Meta dedup key). Also the admin diagnostics; 14-day retention; ctx wiped when final.';
comment on table public.marketing_consent_log is
  'Cookie consent proof (0194): date, banner version and choices per browser (consent_id), linked to the account when signed in.';
