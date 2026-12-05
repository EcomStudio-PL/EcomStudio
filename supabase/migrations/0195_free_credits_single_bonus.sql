-- 0195 — Free credits: ONE bonus, only after verification + survey (05.12.2026).
-- docs/hotfix-free-credits-timezone-2026-12-05.md
--
-- THE BUG. A new account received 25 credits at birth from handle_new_user()
-- (get_welcome_credits() = app_settings.user_defaults.welcome_credits = 25,
-- source 'signup') AND then the 10 from the welcome survey bonus
-- (claim_welcome_bonus, app_settings.welcome_bonus.amount) — 35 in total.
-- bootstrap_current_user() (the recovery path for an account without a
-- workspace) granted the same 25 ('bootstrap_recovery').
--
-- THE RULE FROM NOW ON:
--   · registration (e-mail, Google OAuth, any method — they all pass through
--     the auth.users trigger) creates the wallet with 0 and grants nothing;
--   · e-mail verification grants nothing;
--   · the ONLY free grant is the welcome survey bonus — app_settings.welcome_bonus
--     (admin: Rejestracja i bonus powitalny), once per ACCOUNT, after a verified
--     e-mail and a valid survey, through apply_credit_transaction();
--   · plan Free has no monthly pool (monthly_credits = 0). Nothing granted it
--     before either — no cron, no Stripe price — the 10 only printed "/mies.".
--
-- Untouched: paid plans, their credits and renewals (stripe_settle_v2,
-- credit_lots_tick, tranches), top-ups, admin grants, the ledger, existing
-- transactions and balances. Nothing is taken back from existing accounts.
--
-- ROLLBACK: re-apply the previous bodies of handle_new_user (0074/0039 lineage,
-- with the `if v_open then perform apply_credit_transaction(... get_welcome_credits() ...)`
-- block), bootstrap_current_user (0006), claim_welcome_bonus and
-- ensure_welcome_bonus_offer (0133-era), get_welcome_credits (coalesce(user_defaults
-- .welcome_credits, 25)); `update app_settings set value = jsonb_set(value,
-- '{welcome_credits}', '25') where key = 'user_defaults'`; `update
-- subscription_plans set monthly_credits = 10 where slug = 'free'`.

-- 1 ── registration: profile, preferences, workspace, member, wallet at 0 ─────
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ws_id uuid;
  v_name text;
  v_first text;
  v_last text;
  v_company boolean;
  v_marketing boolean;
  v_terms boolean;
  v_open boolean;
  m jsonb;
begin
  m := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_first := nullif(left(trim(m->>'first_name'), 80), '');
  v_last  := nullif(left(trim(m->>'last_name'), 80), '');
  v_name := coalesce(
    nullif(left(trim(m->>'full_name'), 160), ''),
    nullif(trim(concat_ws(' ', v_first, v_last)), ''),
    split_part(new.email, '@', 1));
  v_company   := lower(coalesce(m->>'company_account', 'false')) in ('true','t','1');
  v_marketing := lower(coalesce(m->>'marketing_consent', 'false')) in ('true','t','1');
  v_terms     := lower(coalesce(m->>'accepted_terms', 'false')) in ('true','t','1');

  v_open := public.platform_signup_open();

  insert into public.profiles (
    id, email, full_name,
    first_name, last_name, phone,
    acquisition_source, acquisition_source_other,
    company_account, company_name, tax_id,
    company_street, company_postal_code, company_city, company_country,
    marketing_consent, marketing_consent_at,
    accepted_terms_at, accepted_privacy_at,
    blocked
  ) values (
    new.id, new.email, v_name,
    v_first, v_last, nullif(left(trim(m->>'phone'), 32), ''),
    nullif(left(m->>'acquisition_source', 40), ''),
    nullif(left(trim(m->>'acquisition_source_other'), 200), ''),
    v_company,
    nullif(left(trim(m->>'company_name'), 200), ''),
    nullif(left(trim(m->>'tax_id'), 20), ''),
    nullif(left(trim(m->>'company_street'), 200), ''),
    nullif(left(trim(m->>'company_postal_code'), 12), ''),
    nullif(left(trim(m->>'company_city'), 120), ''),
    nullif(left(trim(m->>'company_country'), 80), ''),
    v_marketing,
    case when v_marketing then now() end,
    case when v_terms then now() end,
    case when v_terms then now() end,
    not v_open
  );

  insert into public.user_preferences (user_id, locale)
    values (new.id, coalesce(nullif(m->>'locale',''), 'pl'));
  insert into public.workspaces (name, owner_id) values (v_name, new.id) returning id into v_ws_id;
  insert into public.workspace_members (workspace_id, user_id, role) values (v_ws_id, new.id, 'owner');
  -- 0 credits at birth. The free credits are the welcome survey bonus only.
  insert into public.credit_wallets (workspace_id, balance) values (v_ws_id, 0);

  return new;
end;
$function$;

-- 2 ── recovery path: same, no grant ─────────────────────────────────────────
create or replace function public.bootstrap_current_user()
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_name text;
  v_ws_id uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  select email, coalesce(raw_user_meta_data->>'full_name', split_part(email, '@', 1))
    into v_email, v_name
    from auth.users where id = v_uid;

  insert into public.profiles (id, email, full_name)
    values (v_uid, v_email, v_name)
    on conflict (id) do nothing;

  insert into public.user_preferences (user_id)
    values (v_uid)
    on conflict (user_id) do nothing;

  select workspace_id into v_ws_id
    from public.workspace_members
    where user_id = v_uid
    order by created_at asc
    limit 1;

  if v_ws_id is null then
    insert into public.workspaces (name, owner_id) values (v_name, v_uid) returning id into v_ws_id;
    insert into public.workspace_members (workspace_id, user_id, role) values (v_ws_id, v_uid, 'owner');
  end if;

  if not exists (select 1 from public.credit_wallets where workspace_id = v_ws_id) then
    insert into public.credit_wallets (workspace_id, balance) values (v_ws_id, 0);
  end if;
end;
$function$;

-- 3 ── the number the registration form may promise: the survey bonus ────────
-- (active ? amount : 0). It is no longer granted at birth by anything.
create or replace function public.get_welcome_credits()
returns integer
language sql
stable security definer
set search_path to 'public'
as $function$
  select coalesce((select case when coalesce((value->>'active')::boolean, false)
                               then greatest(0, coalesce((value->>'amount')::int, 0)) else 0 end
                     from public.app_settings where key = 'welcome_bonus'), 0);
$function$;

-- The old "credits at birth" setting now states the truth: 0. It is read by
-- the prelaunch admin as "what an account gets at registration today".
update public.app_settings
   set value = jsonb_set(value, '{welcome_credits}', '0'::jsonb), updated_at = now()
 where key = 'user_defaults' and coalesce((value->>'welcome_credits')::int, -1) <> 0;

-- 4 ── the offer: never a second one once an account has claimed ─────────────
create or replace function public.ensure_welcome_bonus_offer(
  p_user_id uuid, p_amount integer, p_hours integer,
  p_campaign_version integer default 1, p_eligible_at timestamptz default now()
)
returns public.welcome_bonus_offers
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_offer public.welcome_bonus_offers;
  v_config jsonb;
  v_amount integer;
  v_hours integer;
  v_campaign integer;
  v_verified_at timestamptz;
begin
  if auth.uid() is null then
    raise exception 'unauthenticated';
  end if;
  if p_user_id is null or p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  select email_confirmed_at into v_verified_at from auth.users where id = p_user_id;
  if v_verified_at is null then
    raise exception 'not_verified';
  end if;

  -- ONCE PER ACCOUNT: a claimed offer of ANY campaign version is the answer,
  -- so bumping the campaign never opens a second bonus for the same person.
  select * into v_offer from public.welcome_bonus_offers
   where user_id = p_user_id and claimed_at is not null
   order by claimed_at limit 1;
  if found then
    return v_offer;
  end if;

  select value into v_config from public.app_settings where key = 'welcome_bonus';
  if v_config is null or coalesce((v_config->>'active')::boolean, false) is not true then
    raise exception 'bonus_inactive';
  end if;
  v_amount   := coalesce((v_config->>'amount')::integer, 0);
  v_hours    := coalesce((v_config->>'hours')::integer, 0);
  v_campaign := coalesce((v_config->>'campaign_version')::integer, 1);
  if v_amount <= 0 or v_amount > 100000 or v_hours <= 0 or v_hours > 8760 then
    raise exception 'invalid_offer_config';
  end if;

  insert into public.welcome_bonus_offers
      (user_id, campaign_version, reward_amount, eligible_at, expires_at)
    values
      (p_user_id, v_campaign, v_amount, v_verified_at,
       v_verified_at + make_interval(hours => v_hours))
    on conflict (user_id, campaign_version) do nothing;

  select * into v_offer from public.welcome_bonus_offers
    where user_id = p_user_id and campaign_version = v_campaign;

  if v_offer.status = 'ELIGIBLE' and v_offer.expires_at <= now() then
    update public.welcome_bonus_offers set status = 'EXPIRED'
      where id = v_offer.id returning * into v_offer;
  end if;

  return v_offer;
end;
$function$;

-- 5 ── the claim: verified, valid survey, once per account, atomic ───────────
create or replace function public.claim_welcome_bonus(p_answers jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_user_id uuid := auth.uid();
  v_offer public.welcome_bonus_offers;
  v_prior public.welcome_bonus_offers;
  v_wallet_id uuid;
  v_tx_id uuid;
  v_balance numeric;
  v_key text;
  v_value jsonb;
  v_answers jsonb := case when jsonb_typeof(p_answers) = 'object' then p_answers else '{}'::jsonb end;
  v_questions jsonb;
  q jsonb;
  v_amount integer;
begin
  if v_user_id is null then
    return jsonb_build_object('ok', false, 'error', 'unauthenticated');
  end if;

  -- One claim at a time per person — across tabs, devices and campaign versions.
  perform pg_advisory_xact_lock(hashtext('welcome_bonus:' || v_user_id::text));

  if not exists (select 1 from auth.users where id = v_user_id and email_confirmed_at is not null) then
    return jsonb_build_object('ok', false, 'error', 'not_verified');
  end if;

  -- ONCE PER ACCOUNT: any claimed offer, or any survey-bonus entry this person
  -- ever received, closes the door (a new workspace or a new campaign version
  -- does not reopen it).
  select * into v_prior from public.welcome_bonus_offers
   where user_id = v_user_id and claimed_at is not null order by claimed_at limit 1;
  if found then
    return jsonb_build_object('ok', false, 'error', 'already_claimed', 'amount', v_prior.reward_amount);
  end if;
  if exists (select 1 from public.credit_transactions
              where created_by = v_user_id and type = 'bonus'
                and metadata->>'source' = 'welcome_survey_bonus') then
    return jsonb_build_object('ok', false, 'error', 'already_claimed');
  end if;

  select * into v_offer from public.welcome_bonus_offers
    where user_id = v_user_id
    order by campaign_version desc
    limit 1
    for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'no_offer');
  end if;

  if v_offer.claimed_at is not null then
    return jsonb_build_object('ok', false, 'error', 'already_claimed',
                              'amount', v_offer.reward_amount);
  end if;

  if v_offer.expires_at <= now() then
    update public.welcome_bonus_offers set status = 'EXPIRED' where id = v_offer.id;
    return jsonb_build_object('ok', false, 'error', 'expired');
  end if;

  -- A VALID SURVEY: every enabled, required question of the campaign has an
  -- answer (the action also checks the options and the "Inne" text). With no
  -- stored questions, at least one answer is required.
  select value->'questions' into v_questions from public.app_settings where key = 'welcome_bonus_content';
  if jsonb_typeof(v_questions) = 'array' and jsonb_array_length(v_questions) > 0 then
    for q in select * from jsonb_array_elements(v_questions) loop
      if coalesce((q->>'enabled')::boolean, true) and coalesce((q->>'required')::boolean, false)
         -- coalesce: a MISSING key gives jsonb_typeof(null) = null, and a null
         -- condition would let the claim through.
         and not coalesce(jsonb_typeof(v_answers->(q->>'key')) = 'array'
                          and jsonb_array_length(v_answers->(q->>'key')) > 0, false) then
        return jsonb_build_object('ok', false, 'error', 'missing_answer', 'missing', q->>'key');
      end if;
    end loop;
  elsif not exists (select 1 from jsonb_each(v_answers) e
                     where jsonb_typeof(e.value) = 'array' and jsonb_array_length(e.value) > 0) then
    return jsonb_build_object('ok', false, 'error', 'missing_answer');
  end if;

  select w.id, w.balance into v_wallet_id, v_balance
    from public.credit_wallets w
    join public.workspaces ws on ws.id = w.workspace_id
    where ws.owner_id = v_user_id
    order by ws.created_at asc
    limit 1;
  if v_wallet_id is null then
    return jsonb_build_object('ok', false, 'error', 'no_wallet');
  end if;

  for v_key, v_value in select * from jsonb_each(v_answers)
  loop
    if jsonb_typeof(v_value) <> 'array' then continue; end if;
    insert into public.onboarding_survey_responses (user_id, offer_id, question_key, answer)
      values (
        v_user_id, v_offer.id, left(v_key, 60),
        (select coalesce(array_agg(left(x, 120)), '{}') from jsonb_array_elements_text(v_value) as t(x))
      )
      on conflict (user_id, question_key) do update set answer = excluded.answer;
  end loop;

  -- The amount is the one frozen on the offer when it was opened (what the
  -- customer was promised), never anything from the request.
  v_amount := v_offer.reward_amount;
  v_tx_id := public.apply_credit_transaction(
    v_wallet_id,
    v_amount,
    'bonus'::credit_tx_type,
    'Bonus powitalny — ankieta onboardingowa',
    v_offer.id,
    jsonb_build_object('source', 'welcome_survey_bonus',
                       'campaign_version', v_offer.campaign_version),
    v_user_id
  );

  update public.welcome_bonus_offers
    set claimed_at = now(), status = 'CLAIMED', credit_transaction_id = v_tx_id
    where id = v_offer.id;

  select balance into v_balance from public.credit_wallets where id = v_wallet_id;

  return jsonb_build_object('ok', true, 'amount', v_amount,
                            'balance', v_balance, 'transaction_id', v_tx_id);
end;
$function$;

-- 6 ── plan Free: an account status, no monthly pool ─────────────────────────
update public.subscription_plans set monthly_credits = 0 where slug = 'free' and monthly_credits <> 0;

comment on function public.get_welcome_credits() is
  '0195: the survey bonus a new account can claim (welcome_bonus.active ? amount : 0). Granted ONLY by claim_welcome_bonus — never at registration.';
