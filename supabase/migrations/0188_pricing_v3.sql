-- 0188 — PRICING V3 (approved 01.12.2026), switched in ONE transaction.
--
-- The eight new USD Prices exist in Stripe LIVE on the EXISTING products
-- (grovbase_plan_mini / _starter / _pro / _agency), tax_behavior = inclusive
-- (gross, as in 0175 — Stripe Tax does not add VAT on top). Each plan's
-- price, Stripe Price id and confirmed amount move in one statement.
--
-- Changes only the offer for NEW purchases. No wallet, lot, transaction,
-- tranche, subscription or order is touched; open orders keep their pinned
-- quote (input.quote). A copy of the rows it changes is kept first.
-- Old Stripe Prices stay in Stripe and in history (existing subscriptions —
-- none active on 01.12.2026 — keep resolving through stripe_price_for).

-- Stripe Prices created 01.12.2026 on the existing products, tax_behavior = inclusive.

insert into public.billing_config_snapshots (label, data)
select 'before-pricing-v3', jsonb_build_object(
  'plans', (select jsonb_agg(to_jsonb(p)) from public.subscription_plans p),
  'services', (select jsonb_agg(to_jsonb(s)) from public.service_catalog s
                where slug in ('prompt_generation', 'grovshot_image_2k', 'grovshot_image_4k', 'tool_thumbnail')),
  'models', (select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'pricing', m.pricing, 'credit_cost', m.credit_cost))
               from public.ai_models m where m.model_identifier = 'gemini-3-pro-image'),
  'pricing_cards', (select doc from public.pricing_cards where id = 'cards'));

/* ── plans: USD gross; annual = 12 months for the price of 10 ─────────────*/
update public.subscription_plans p set
  price_cents = v.monthly_cents,
  annual_price_cents = v.annual_cents,
  monthly_credits = v.credits,
  stripe_price_id_monthly = v.price_monthly,
  stripe_price_id_annual = v.price_annual,
  stripe_price_monthly_cents = v.monthly_cents,
  stripe_price_annual_cents = v.annual_cents,
  stripe_sync_status = 'synced',
  stripe_synced_at = now(),
  stripe_sync_error = null
from (values
  ('mini',     1290,  12900,  20, 'price_1UhquWPOBRMZKbwYnatgtxul',    'price_1UhquaPOBRMZKbwYYJD9Z1sS'),
  ('starter',  2990,  29900,  50, 'price_1UhqucPOBRMZKbwY5mUdD9Vp', 'price_1UhqufPOBRMZKbwY928Qr4uQ'),
  ('pro',     10990, 109900, 200, 'price_1UhquhPOBRMZKbwYtVCIklLa',     'price_1UhqujPOBRMZKbwY9vqj4AfU'),
  ('agency',  29990, 299900, 575, 'price_1UhqulPOBRMZKbwYeKBvs3Ab',  'price_1UhqunPOBRMZKbwYYLe0oxfC')
) as v(slug, monthly_cents, annual_cents, credits, price_monthly, price_annual)
where p.slug = v.slug;

/* ── GrovShot: analysis 5, image 2K 2 / 4K 2.75; one shot again 1 / 2 ────*/
update public.service_catalog set credits_cost = 5 where slug = 'prompt_generation';
update public.service_catalog set credits_cost = 2 where slug = 'grovshot_image_2k';
update public.service_catalog set credits_cost = 2.75 where slug = 'grovshot_image_4k';
insert into public.service_catalog (slug, name, category, service_type, unit, credits_cost, enabled, metadata)
values ('grovshot_regen_2k', 'GrovShot — ponowienie ujęcia 2K (bez analizy)', 'grovshot', 'image', 'generation', 1, true, '{"pricing": "pricing-v3"}'),
       ('grovshot_regen_4k', 'GrovShot — ponowienie ujęcia 4K (bez analizy)', 'grovshot', 'image', 'generation', 2, true, '{"pricing": "pricing-v3"}')
on conflict (slug) do update set credits_cost = excluded.credits_cost, enabled = true;

/* ── Packshot / Nano Banana Pro: 1K/2K 1, 4K 2. Miniaturka stays 2. ──────*/
update public.ai_models set pricing = '{"1K": 1, "2K": 1, "4K": 2}'::jsonb, credit_cost = 1
 where model_identifier = 'gemini-3-pro-image' and name = 'Nano Banana Pro';
update public.service_catalog set credits_cost = 2 where slug = 'tool_thumbnail';

/* ── plan cards: features not available yet are no longer advertised ─────
   (hidden, not deleted — the card editor can show them again). */
update public.pricing_cards set doc = jsonb_set(doc, '{plans,pro,groups}', (
  select jsonb_agg(
    case
      when g->>'id' in ('highlights', 'tools') then jsonb_set(g, '{items}',
        (case when g->>'id' = 'tools' then
           '[{"id":"f:toolGrovshot","status":"auto","feature":"toolGrovshot"},{"id":"f:toolCreate","status":"auto","feature":"toolCreate"},{"id":"f:toolPackshot","status":"auto","feature":"toolPackshot"},{"id":"f:toolThumbnail","status":"auto","feature":"toolThumbnail"}]'::jsonb
         else '[]'::jsonb end)
        || (select jsonb_agg(case when i->>'feature' in ('priority', 'video', 'seats', 'operator')
                                  then i || '{"hidden": true}'::jsonb else i end)
              from jsonb_array_elements(g->'items') i))
      when g->>'id' = 'team' then g || '{"hidden": true}'::jsonb
      when g->>'id' = 'output' then jsonb_set(g, '{items}',
        '[{"id":"f:noWatermark","status":"auto","feature":"noWatermark"},{"id":"f:regenerate","status":"auto","feature":"regenerate"},{"id":"f:inspirations","status":"auto","feature":"inspirations"}]'::jsonb
        || (g->'items'))
      else g end)
  from jsonb_array_elements(doc->'plans'->'pro'->'groups') g)), updated_at = now()
 where id = 'cards' and doc #> '{plans,pro,groups}' is not null;
