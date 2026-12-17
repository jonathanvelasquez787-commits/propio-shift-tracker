-- Quita el tope de 100,000 llamadas por cuenta.
-- La cuenta de llamadas (public.call_quotas) se sigue llevando y el candado por
-- usuario se mantiene; solo desaparece el rechazo TOO_MANY_CALLS en sus tres
-- lugares: el disparador de llamadas, el envío a la nube y la restauración de
-- una copia diaria. Siguen los topes por envío (5 MiB), state (2 MiB) y settings (1 MiB).

create or replace function public.reserve_call_quota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));

  if not exists (select 1 from public.call_quotas where user_id = new.user_id) then
    insert into public.call_quotas (user_id, call_count)
    select new.user_id, count(*)::bigint
    from public.calls
    where user_id = new.user_id
    group by user_id
    on conflict (user_id) do nothing;
    insert into public.call_quotas (user_id, call_count)
    values (new.user_id, 0)
    on conflict (user_id) do nothing;
  end if;

  if exists (
    select 1 from public.calls
    where user_id = new.user_id and call_id = new.call_id
  ) then
    return new;
  end if;

  update public.call_quotas
  set call_count = call_count + 1
  where user_id = new.user_id;
  return new;
end;
$$;

create or replace function public.push_user_data_v2(
  p_state jsonb,
  p_settings jsonb,
  p_call_upserts jsonb default '[]'::jsonb,
  p_call_deletes text[] default '{}'::text[],
  p_expected_updated_at timestamptz default null,
  p_device_id text default null,
  p_device_label text default null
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

  return jsonb_build_object('ok', true, 'conflict', false, 'updated_at', fresh);
end;
$$;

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
  delete from public.calls where user_id = p_user_id;
  insert into public.calls (user_id, call_id, payload)
    select p_user_id, item->>'id', item from jsonb_array_elements(saved->'calls') item;
  update public.user_data set state = saved->'state', settings = saved->'settings',
    calls = '[]'::jsonb, schema_version = 2,
    device_id = 'operator-restore', device_label = 'Backup recovery'
    where user_id = p_user_id returning updated_at into fresh;
  return jsonb_build_object('ok', true, 'conflict', false, 'updated_at', fresh);
end;
$$;
