-- Shifts and pauses (state.events, state.pauseHistory) are about 2 KB a day, so
-- left inside state they fill the 2 MiB cloud limit in about 3 years. This adds
-- the server half of keeping them OUT of state: one row per account and month in
-- public.event_months, with no limit on how many months an account may hold.
--
-- Nothing here changes what the app does today: no client writes the table yet,
-- and push_user_data_v2 behaves exactly as before for a caller that does not pass
-- the two new parameters. It is safe to run before or after any app version.
--
-- A month row is {"month":"2026-12","events":[...],"pauseHistory":[...]}.
-- Which month an event belongs to is the client's decision; the server only
-- checks the shape. The per-row and per-request sizes are safety limits for one
-- request, not a limit on history.

create table if not exists public.event_months (
  user_id uuid not null references auth.users(id) on delete cascade,
  month text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, month),
  constraint event_months_month_format check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  constraint event_months_payload_shape check (jsonb_typeof(payload) = 'object'),
  constraint event_months_payload_size check (octet_length(payload::text) <= 4194304)
);
alter table public.event_months enable row level security;

drop policy if exists "event_months: el dueño lee lo suyo" on public.event_months;
create policy "event_months: el dueño lee lo suyo" on public.event_months for select using (auth.uid() = user_id);
drop policy if exists "event_months: el dueño inserta lo suyo" on public.event_months;
create policy "event_months: el dueño inserta lo suyo" on public.event_months for insert with check (auth.uid() = user_id);
drop policy if exists "event_months: el dueño actualiza lo suyo" on public.event_months;
create policy "event_months: el dueño actualiza lo suyo" on public.event_months for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "event_months: el dueño borra lo suyo" on public.event_months;
create policy "event_months: el dueño borra lo suyo" on public.event_months for delete using (auth.uid() = user_id);

revoke all on public.event_months from public, anon;
grant select, insert, update, delete on public.event_months to authenticated;
grant all on public.event_months to service_role;

-- Same function with two optional parameters at the end. The old signature is
-- dropped first: two overloads would make PostgREST refuse every call as ambiguous.
drop function if exists public.push_user_data_v2(jsonb, jsonb, jsonb, text[], timestamptz, text, text);

create or replace function public.push_user_data_v2(
  p_state jsonb,
  p_settings jsonb,
  p_call_upserts jsonb default '[]'::jsonb,
  p_call_deletes text[] default '{}'::text[],
  p_expected_updated_at timestamptz default null,
  p_device_id text default null,
  p_device_label text default null,
  p_month_upserts jsonb default '[]'::jsonb,
  p_month_deletes text[] default '{}'::text[]
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  actual timestamptz;
  fresh timestamptz;
begin
  if uid is null then raise exception 'NOT_AUTHENTICATED' using errcode = '28000'; end if;
  if octet_length(coalesce(p_state, '{}'::jsonb)::text) > 2097152 then raise exception 'STATE_TOO_LARGE'; end if;
  if octet_length(coalesce(p_settings, '{}'::jsonb)::text) > 1048576 then raise exception 'SETTINGS_TOO_LARGE'; end if;
  if jsonb_typeof(coalesce(p_call_upserts, '[]'::jsonb)) <> 'array' then raise exception 'CALLS_INVALID'; end if;
  if octet_length(coalesce(p_call_upserts, '[]'::jsonb)::text) > 5242880 then raise exception 'CALL_BATCH_TOO_LARGE'; end if;
  if jsonb_typeof(coalesce(p_month_upserts, '[]'::jsonb)) <> 'array' then raise exception 'MONTHS_INVALID'; end if;
  if octet_length(coalesce(p_month_upserts, '[]'::jsonb)::text) > 5242880 then raise exception 'MONTH_BATCH_TOO_LARGE'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_month_upserts, '[]'::jsonb)) item
    where jsonb_typeof(item) <> 'object'
      or coalesce(item->>'month', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
      or jsonb_typeof(coalesce(item->'events', '[]'::jsonb)) <> 'array'
      or jsonb_typeof(coalesce(item->'pauseHistory', '[]'::jsonb)) <> 'array') then
    raise exception 'MONTHS_INVALID';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p_month_upserts, '[]'::jsonb)) item
    where octet_length(item::text) > 4194304) then
    raise exception 'MONTH_TOO_LARGE';
  end if;
  if (select count(*) <> count(distinct item->>'month') from jsonb_array_elements(coalesce(p_month_upserts, '[]'::jsonb)) item) then
    raise exception 'MONTHS_DUPLICATE';
  end if;

  select updated_at into actual from public.user_data where user_id = uid for update;
  if not found then
    insert into public.user_data (user_id, state, calls, settings, schema_version, device_id, device_label)
    values (uid, coalesce(p_state, '{}'::jsonb), '[]'::jsonb, coalesce(p_settings, '{}'::jsonb), 2, p_device_id, p_device_label)
    returning updated_at into fresh;
  else
    if p_expected_updated_at is not null and actual is distinct from p_expected_updated_at then
      return jsonb_build_object('ok', false, 'conflict', true, 'updated_at', actual);
    end if;
    update public.user_data
    set state = coalesce(p_state, state), settings = coalesce(p_settings, settings), schema_version = 2,
        device_id = p_device_id, device_label = p_device_label
    where user_id = uid returning updated_at into fresh;
  end if;

  delete from public.calls where user_id = uid and call_id = any(coalesce(p_call_deletes, '{}'::text[]));
  insert into public.calls (user_id, call_id, payload)
  select uid, item->>'id', item from jsonb_array_elements(coalesce(p_call_upserts, '[]'::jsonb)) item
  where coalesce(item->>'id', '') <> ''
  on conflict (user_id, call_id) do update set payload = excluded.payload, updated_at = now();

  delete from public.event_months where user_id = uid and month = any(coalesce(p_month_deletes, '{}'::text[]));
  insert into public.event_months (user_id, month, payload)
  select uid, item->>'month', item from jsonb_array_elements(coalesce(p_month_upserts, '[]'::jsonb)) item
  on conflict (user_id, month) do update set payload = excluded.payload, updated_at = now();

  return jsonb_build_object('ok', true, 'conflict', false, 'updated_at', fresh);
end;
$$;
revoke all on function public.push_user_data_v2(jsonb, jsonb, jsonb, text[], timestamptz, text, text, jsonb, text[]) from public, anon;
grant execute on function public.push_user_data_v2(jsonb, jsonb, jsonb, text[], timestamptz, text, text, jsonb, text[]) to authenticated;

-- The daily copy inside Supabase now carries the months too.
create or replace function public.create_daily_backup()
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.daily_backups (backup_date, user_id, snapshot)
  select current_date, d.user_id,
    jsonb_build_object(
      'state', d.state,
      'settings', d.settings,
      'calls', coalesce((select jsonb_agg(c.payload order by c.call_id) from public.calls c where c.user_id = d.user_id), '[]'::jsonb),
      'event_months', coalesce((select jsonb_agg(m.payload order by m.month) from public.event_months m where m.user_id = d.user_id), '[]'::jsonb),
      'schema_version', 2,
      'backed_up_at', now()
    )
  from public.user_data d
  on conflict (backup_date, user_id) do update set snapshot = excluded.snapshot, created_at = now();
  delete from public.daily_backups where backup_date < current_date - 30;
end;
$$;
revoke all on function public.create_daily_backup() from public, anon, authenticated;
grant execute on function public.create_daily_backup() to service_role;

-- A copy made before this migration has no 'event_months': its shifts and pauses
-- are inside its state, so restoring it leaves the account with no month rows.
create or replace function public.restore_user_backup(
  p_user_id uuid, p_backup_date date, p_expected_updated_at timestamptz
) returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  saved jsonb;
  actual timestamptz;
  fresh timestamptz;
begin
  if p_expected_updated_at is null then raise exception 'EXPECTED_REVISION_REQUIRED'; end if;
  select updated_at into actual from public.user_data where user_id = p_user_id for update;
  if not found then raise exception 'USER_DATA_NOT_FOUND'; end if;
  if actual is distinct from p_expected_updated_at then
    return jsonb_build_object('ok', false, 'conflict', true, 'updated_at', actual);
  end if;
  select snapshot into saved from public.daily_backups
    where user_id = p_user_id and backup_date = p_backup_date;
  if not found then raise exception 'BACKUP_NOT_FOUND'; end if;
  if jsonb_typeof(saved->'state') <> 'object'
    or jsonb_typeof(saved->'settings') <> 'object'
    or jsonb_typeof(saved->'calls') <> 'array'
    or not (saved ?& array['state','settings','calls'])
    or octet_length((saved->'state')::text) > 2097152
    or octet_length((saved->'settings')::text) > 1048576 then
    raise exception 'BACKUP_INVALID';
  end if;
  if exists (select 1 from jsonb_array_elements(saved->'calls') item
    where jsonb_typeof(item) <> 'object' or coalesce(item->>'id', '') = '') then
    raise exception 'BACKUP_INVALID_CALL';
  end if;
  if (select count(*) <> count(distinct item->>'id') from jsonb_array_elements(saved->'calls') item) then
    raise exception 'BACKUP_DUPLICATE_CALL';
  end if;
  if saved ? 'event_months' then
    if jsonb_typeof(saved->'event_months') <> 'array' then raise exception 'BACKUP_INVALID'; end if;
    if exists (select 1 from jsonb_array_elements(saved->'event_months') item
      where jsonb_typeof(item) <> 'object' or coalesce(item->>'month', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$') then
      raise exception 'BACKUP_INVALID_MONTH';
    end if;
    if (select count(*) <> count(distinct item->>'month') from jsonb_array_elements(saved->'event_months') item) then
      raise exception 'BACKUP_DUPLICATE_MONTH';
    end if;
  end if;
  delete from public.calls where user_id = p_user_id;
  insert into public.calls (user_id, call_id, payload)
    select p_user_id, item->>'id', item from jsonb_array_elements(saved->'calls') item;
  delete from public.event_months where user_id = p_user_id;
  if saved ? 'event_months' then
    insert into public.event_months (user_id, month, payload)
      select p_user_id, item->>'month', item from jsonb_array_elements(saved->'event_months') item;
  end if;
  update public.user_data set state = saved->'state', settings = saved->'settings',
    calls = '[]'::jsonb, schema_version = 2,
    device_id = 'operator-restore', device_label = 'Backup recovery'
    where user_id = p_user_id returning updated_at into fresh;
  return jsonb_build_object('ok', true, 'conflict', false, 'updated_at', fresh);
end;
$$;

create or replace function public.wipe_my_data()
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED' using errcode = '28000'; end if;
  delete from public.calls where user_id = auth.uid();
  delete from public.event_months where user_id = auth.uid();
  delete from public.daily_backups where user_id = auth.uid();
  delete from public.user_data where user_id = auth.uid();
end;
$$;
revoke all on function public.wipe_my_data() from public;
grant execute on function public.wipe_my_data() to authenticated;

-- The paged export, its consistency stamp and the single-statement bundle all
-- know the new table. (lib/ does not read it until its own change.)
create or replace function public.export_recovery_page(p_part text, p_after jsonb default null, p_budget integer default 1000000)
returns jsonb language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  tbl text; key_cols text[]; cols text; cast_after text;
  cur refcursor; item jsonb; items jsonb[] := '{}'; size bigint; acc bigint := 0; more boolean := false; next_key jsonb;
  max_rows constant integer := 500;
begin
  if p_budget is null or p_budget < 1000 then p_budget := 1000000; end if;
  case p_part
    when 'auth_users' then tbl := 'auth.users'; key_cols := '{id}'; cast_after := '($1->>0)::uuid';
    when 'auth_identities' then tbl := 'auth.identities'; key_cols := '{id}'; cast_after := '($1->>0)::uuid';
    when 'profiles' then tbl := 'public.profiles'; key_cols := '{user_id}'; cast_after := '($1->>0)::uuid';
    when 'user_data' then tbl := 'public.user_data'; key_cols := '{user_id}'; cast_after := '($1->>0)::uuid';
    when 'calls' then tbl := 'public.calls'; key_cols := '{user_id,call_id}'; cast_after := '($1->>0)::uuid, ($1->>1)::text';
    when 'event_months' then tbl := 'public.event_months'; key_cols := '{user_id,month}'; cast_after := '($1->>0)::uuid, ($1->>1)::text';
    when 'daily_backups' then tbl := 'public.daily_backups'; key_cols := '{backup_date,user_id}'; cast_after := '($1->>0)::date, ($1->>1)::uuid';
    else raise exception 'EXPORT_PART_UNKNOWN' using errcode = '22023';
  end case;
  cols := 't.' || array_to_string(key_cols, ', t.');

  -- One row is fetched at a time, so only the rows that reach the page (and the
  -- one that overflows it) are turned into JSON. A page always has one row.
  open cur for execute format(
    'select to_jsonb(s) from (select t.* from %s t where $1 is null or (%s) > (%s) order by %s limit %s) s',
    tbl, cols, cast_after, cols, max_rows) using p_after;
  loop
    fetch cur into item;
    exit when not found;
    size := octet_length(item::text);
    if cardinality(items) > 0 and acc + size > p_budget then more := true; exit; end if;
    items := array_append(items, item); acc := acc + size;
  end loop;
  close cur;

  if more or cardinality(items) = max_rows then
    item := items[cardinality(items)];
    select jsonb_agg(item -> k.name order by k.ord) into next_key
      from unnest(key_cols) with ordinality as k(name, ord);
  end if;
  return jsonb_build_object('rows', to_jsonb(items), 'next', next_key);
end $$;
revoke all on function public.export_recovery_page(text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.export_recovery_page(text, jsonb, integer) to service_role;

create or replace function public.export_recovery_stamp()
returns jsonb language sql stable security definer set search_path = public, pg_catalog as $$
  select jsonb_build_object(
    'auth_users', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.id, t.xmin), 0)::numeric), 0) from auth.users t),
    'auth_identities', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.id, t.xmin), 0)::numeric), 0) from auth.identities t),
    'profiles', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.user_id, t.xmin), 0)::numeric), 0) from public.profiles t),
    'user_data', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.user_id, t.xmin), 0)::numeric), 0) from public.user_data t),
    'calls', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.user_id, t.call_id, t.xmin), 0)::numeric), 0) from public.calls t),
    'event_months', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.user_id, t.month, t.xmin), 0)::numeric), 0) from public.event_months t),
    'daily_backups', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.backup_date, t.user_id, t.xmin), 0)::numeric), 0) from public.daily_backups t)
  );
$$;
revoke all on function public.export_recovery_stamp() from public, anon, authenticated;
grant execute on function public.export_recovery_stamp() to service_role;

create or replace function public.export_recovery_bundle()
returns jsonb language sql security definer set search_path = public, pg_catalog as $$
  select jsonb_build_object(
    'format','pst-backup-v1', 'created_at', clock_timestamp(), 'schema_version',2,
    'auth_users',coalesce((select jsonb_agg(to_jsonb(t)) from auth.users t),'[]'::jsonb),
    'auth_identities',coalesce((select jsonb_agg(to_jsonb(t)) from auth.identities t),'[]'::jsonb),
    'profiles',coalesce((select jsonb_agg(to_jsonb(t)) from public.profiles t),'[]'::jsonb),
    'user_data',coalesce((select jsonb_agg(to_jsonb(t)) from public.user_data t),'[]'::jsonb),
    'calls',coalesce((select jsonb_agg(to_jsonb(t)) from public.calls t),'[]'::jsonb),
    'event_months',coalesce((select jsonb_agg(to_jsonb(t)) from public.event_months t),'[]'::jsonb),
    'daily_backups',coalesce((select jsonb_agg(to_jsonb(t)) from public.daily_backups t),'[]'::jsonb),
    'schema_manifest',jsonb_build_object(
      'columns',(select jsonb_agg(to_jsonb(c)) from information_schema.columns c where table_schema='public'),
      'auth_columns',(select jsonb_agg(to_jsonb(c)) from information_schema.columns c where table_schema='auth' and table_name in ('users','identities')),
      'policies',(select jsonb_agg(to_jsonb(p)) from pg_policies p where schemaname='public'),
      'indexes',(select jsonb_agg(to_jsonb(i)) from pg_indexes i where schemaname='public'),
      'functions',(select jsonb_agg(jsonb_build_object('name',p.proname,'definition',pg_get_functiondef(p.oid)))
        from pg_proc p join pg_namespace n on p.pronamespace=n.oid where n.nspname='public' and p.prokind='f'),
      'jobs',(select jsonb_agg(jsonb_build_object('name',jobname,'schedule',schedule,'active',active)) from cron.job)
    )
  );
$$;
revoke all on function public.export_recovery_bundle() from public, anon, authenticated;
grant execute on function public.export_recovery_bundle() to service_role;

-- The health check also watches that row security stays on for the new table.
create or replace function public.production_readiness()
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  checks jsonb;
begin
  checks := jsonb_build_object(
    'rls', (select count(*) = 8 and bool_and(c.relrowsecurity)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname in
        ('profiles','user_data','calls','event_months','app_errors','daily_backups','rate_limit_buckets','call_quotas')),
    'private_functions',
      not has_function_privilege('anon', 'public.email_for_login_identifier(text)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_for_login_identifier(text)', 'execute')
      and not has_function_privilege('anon', 'public.consume_rate_limit(text,integer,integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.consume_rate_limit(text,integer,integer)', 'execute')
      and not has_function_privilege('anon', 'public.wipe_my_data()', 'execute')
      and not has_function_privilege('anon', 'public.handle_new_user()', 'execute'),
    'backup_job', exists (
      select 1 from cron.job j where j.jobname = 'propio-daily-backup' and j.active
      and exists (select 1 from cron.job_run_details r where r.jobid = j.jobid
        and r.status = 'succeeded' and r.end_time > now() - interval '26 hours')),
    'retention_job', exists (
      select 1 from cron.job j where j.jobname = 'propio-prune-app-errors' and j.active
      and exists (select 1 from cron.job_run_details r where r.jobid = j.jobid
        and r.status = 'succeeded' and r.end_time > now() - interval '20 minutes')),
    'backup_coverage', not exists (
      select 1 from public.user_data d where d.created_at < now() - interval '26 hours'
      and not exists (select 1 from public.daily_backups b where b.user_id = d.user_id
        and b.created_at > now() - interval '26 hours'))
  );
  return jsonb_build_object('ok', (select bool_and(value::boolean) from jsonb_each_text(checks)), 'checks', checks);
end;
$$;
revoke all on function public.production_readiness() from public, anon, authenticated;
grant execute on function public.production_readiness() to service_role;
