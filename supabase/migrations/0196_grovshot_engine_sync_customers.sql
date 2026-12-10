-- ════════════════════════════════════════════════════════════════════════════
-- 0196 — V4.06 A · GROVSHOT ENGINE SYNC: customers run the engine admins run.
--
-- DATA ONLY. No table, column, function, policy or grant changes.
--
-- WHY (diagnosed on PROD 10.12.2026, read-only):
--   · feature flag `grovshot_engine_v2` had roles {admin}: a customer's
--     lifestyle order never reached the accepted engine (GrovShot 1.1: Opus 5.5
--     card/plan/prompt, Nano Banana Pro, Prompt B, knowledge v5) — it ran the
--     earlier GrovBase Shot path (one Sonnet analysis, the image model picked
--     in the panel, e.g. gpt-image-2, no QC);
--   · the production release v1 pinned `reference_mode = exact_admin`: even on
--     the 1.1 engine a customer's order would get the "auto" reference
--     selector while an admin's order gets Exact References (the plan's
--     photos unchanged) — the 26–27.11 results the admins accepted.
--   (The third cause — a margin projection that kept non-admins on V1 — is
--   code: lib/server/grovshot-v2/flag.ts, same commit.)
--
-- WHAT (the owner approved: „Zatwierdzam udostępnienie klientom tej samej
-- dopracowanej wersji silnika GrovShot, z której korzystamy obecnie jako
-- administratorzy”):
--   1. app_settings.grovshot_shot.prompt.references: "exact_admin" → "exact"
--      (only while the live settings ARE the production release's settings);
--   2. release v2 = the live snapshot (0187 grovshot_engine_live_snapshot) —
--      refused unless it is the production release with exactly one change,
--      prompt.references / reference_mode → "exact" (same engine_impl,
--      knowledge id + sha, models, prompt variant, compat) — published as
--      Produkcyjna; v1 archived (kept for rollback). Admins' orders are
--      unchanged (exact_admin already gave them exact); orders already started
--      keep the release they pinned (input.release) to the end;
--   3. feature flag grovshot_engine_v2: roles {admin} → no roles (everyone),
--      only while it is exactly enabled + {admin} + no plans + 100 %.
--   A trial workspace (no paid plan) stays on V1 — V2 does not draw the trial
--   watermark (flag.ts); that is a plan restriction and is kept.
--
-- PREVIOUS VALUES (PROD, read before this migration):
--   feature_flags  grovshot_engine_v2: enabled=true, roles={admin}, plans=null, rollout_percent=100
--   app_settings   grovshot_shot.prompt = {"variant":"b","references":"exact_admin"}
--   release v1     id 38b36edc-3172-41d3-92c6-8fdb3cd3e182, production, reference_mode exact_admin,
--                  config_sha256 1d2a8ba99ea77f07709a1a0d9569b78b099bec10d18598d9e20fc9bfc310cea5
--
-- ROLLBACK (no deploy needed; new orders only — started orders keep their pin):
--   · customers back on V1 at once:      Admin → System → flags → grovshot_engine_v2 → roles: admin
--       (SQL: update public.feature_flags set roles = array['admin'] where flag = 'grovshot_engine_v2';)
--   · references back to exact_admin:    Admin → GrovShot → Wersje silnika → v1 → Opublikuj (type 1)
--       (as an admin: select public.grovshot_engine_version_set('<v1 id>', 'publish', 1, 'rollback V4.06');)
--     and the live setting, so a later snapshot matches:
--       update public.app_settings set value = jsonb_set(value, '{prompt,references}', '"exact_admin"')
--        where key = 'grovshot_shot';
-- Re-running this migration changes nothing (every step checks its own state).
-- ════════════════════════════════════════════════════════════════════════════
set local lock_timeout = '10s';

do $$
declare
  v_prod public.grovshot_engine_versions;
  v_live jsonb;
  s jsonb;
  v_id uuid;
  v_number integer;
  v_flag int;
begin
  if to_regclass('public.grovshot_engine_versions') is null then
    raise notice '0196: no GrovShot releases on this database (0187 not applied) — nothing to sync.';
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('grovshot-engine-versions', 0));
  select * into v_prod from public.grovshot_engine_versions where status = 'production';
  if v_prod.id is null then
    raise notice '0196: no production GrovShot release here — nothing to sync.';
    return;
  end if;

  if v_prod.reference_mode = 'exact' then
    raise notice '0196: production release v% already gives every order exact references.', v_prod.number;
  elsif v_prod.reference_mode <> 'exact_admin' then
    raise exception '0196: production release v% has reference_mode %, not exact_admin — not the diagnosed state, nothing changed',
      v_prod.number, v_prod.reference_mode;
  else
    -- 1. The live setting — only while it IS the release's settings.
    select value into v_live from public.app_settings where key = 'grovshot_shot';
    if v_live is distinct from v_prod.settings then
      raise exception '0196: the live GrovShot settings differ from production release v% — refusing to publish a different engine, nothing changed',
        v_prod.number;
    end if;
    update public.app_settings
       set value = jsonb_set(value, '{prompt,references}', '"exact"'::jsonb, true)
     where key = 'grovshot_shot';

    -- 2. The snapshot must be the production release with exactly that one change.
    s := public.grovshot_engine_live_snapshot(v_prod.models->'image'->>'identifier');
    if s is null
       or (s->>'kb_version_id')::uuid is distinct from v_prod.kb_version_id
       or (s->>'kb_version')::integer is distinct from v_prod.kb_version
       or (s->>'kb_sha256') is distinct from v_prod.kb_sha256
       or (s->'models') is distinct from v_prod.models
       or (s->>'prompt_variant') is distinct from v_prod.prompt_variant
       or (s->>'reference_mode') is distinct from 'exact'
       or ((s->'settings') #- '{prompt,references}') is distinct from (v_prod.settings #- '{prompt,references}') then
      raise exception '0196: the live snapshot is not production release v% with exact references — nothing changed', v_prod.number;
    end if;

    select coalesce(max(number), 0) + 1 into v_number from public.grovshot_engine_versions;
    update public.grovshot_engine_versions set status = 'archived', archived_at = now() where id = v_prod.id;
    insert into public.grovshot_engine_versions (
      number, name, description, status, engine_impl, settings, kb_version_id, kb_version, kb_sha256, models,
      prompt_variant, reference_mode, compat, config_sha256, published_at)
    values (
      v_number, 'GrovShot 1.1 — dla wszystkich',
      'V4.06 (10.12.2026): ten sam zaakceptowany silnik co v' || v_prod.number || ' (implementacja, baza wiedzy, modele, Prompt B) — '
        || 'Exact References dla KAŻDEGO zamówienia (v' || v_prod.number || ': exact_admin, tylko administratorzy). '
        || 'Rollback: opublikuj v' || v_prod.number || '. Migracja 0196.',
      'production', v_prod.engine_impl, s->'settings', (s->>'kb_version_id')::uuid, (s->>'kb_version')::integer,
      s->>'kb_sha256', s->'models', s->>'prompt_variant', s->>'reference_mode', v_prod.compat,
      public.grovshot_engine_config_sha(v_prod.engine_impl, s->'settings', s->>'kb_sha256', s->'models'), now())
    returning id into v_id;
    insert into public.grovshot_engine_version_events (version_id, action, from_version_id, note) values
      (v_id, 'created', v_prod.id, 'V4.06: snapshot v' || v_prod.number || ' + Exact References dla wszystkich (migracja 0196)'),
      (v_id, 'published', v_prod.id, 'V4.06: klienci na tym samym silniku co administratorzy (migracja 0196); rollback = opublikuj v' || v_prod.number);
  end if;

  -- 3. The flag: everyone — only from the diagnosed state.
  update public.feature_flags
     set roles = null
   where flag = 'grovshot_engine_v2' and enabled
     and roles = array['admin']::text[] and plans is null and coalesce(rollout_percent, 100) = 100;
  get diagnostics v_flag = row_count;
  if v_flag = 0 then
    raise notice '0196: flag grovshot_engine_v2 is not {admin}-only (already widened or changed by an admin) — left as it is.';
  end if;
end $$;
