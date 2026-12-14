-- Two fixes for the paged export (20261214200000):
-- 1. Pages are sized by the JSON they return. pg_column_size() reports TOAST
--    values compressed, so a page could come out many times over its budget.
-- 2. export_recovery_stamp() lets the server check that nothing changed while
--    it was reading the pages, which the single-statement export guaranteed.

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

-- A fingerprint of every exported table, taken in one statement. Any insert,
-- update or delete changes a row's xmin or the set of keys, and so the stamp.
create or replace function public.export_recovery_stamp()
returns jsonb language sql stable security definer set search_path = public, pg_catalog as $$
  select jsonb_build_object(
    'auth_users', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.id, t.xmin), 0)::numeric), 0) from auth.users t),
    'auth_identities', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.id, t.xmin), 0)::numeric), 0) from auth.identities t),
    'profiles', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.user_id, t.xmin), 0)::numeric), 0) from public.profiles t),
    'user_data', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.user_id, t.xmin), 0)::numeric), 0) from public.user_data t),
    'calls', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.user_id, t.call_id, t.xmin), 0)::numeric), 0) from public.calls t),
    'daily_backups', (select count(*) || ':' || coalesce(sum(hashtextextended(concat_ws(' ', t.backup_date, t.user_id, t.xmin), 0)::numeric), 0) from public.daily_backups t)
  );
$$;
revoke all on function public.export_recovery_stamp() from public, anon, authenticated;
grant execute on function public.export_recovery_stamp() to service_role;
