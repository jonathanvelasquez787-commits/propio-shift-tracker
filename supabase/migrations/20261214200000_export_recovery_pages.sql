-- The nightly external backup used to ask for the whole bundle in one statement
-- (export_recovery_bundle), which grows with every user and every daily copy and
-- ends up past the API statement timeout. These functions return the same rows in
-- bounded pages instead; the server (lib/recovery-export.js) assembles the bundle.
-- export_recovery_bundle stays untouched (tests compare against it).

create or replace function public.export_recovery_page(p_part text, p_after jsonb default null, p_budget integer default 250000)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  tbl text; cols text; key_expr text; size_expr text; cast_after text; cast_last text;
  r record; n integer := 0; acc bigint := 0; last_key jsonb; more boolean := false; page jsonb;
  max_rows constant integer := 500;
begin
  if p_budget is null or p_budget < 1000 then p_budget := 250000; end if;
  case p_part
    when 'auth_users' then
      tbl := 'auth.users'; cols := 't.id'; key_expr := 'jsonb_build_array(t.id)';
      cast_after := '($1->>0)::uuid'; size_expr := 'pg_column_size(t)';
    when 'auth_identities' then
      tbl := 'auth.identities'; cols := 't.id'; key_expr := 'jsonb_build_array(t.id)';
      cast_after := '($1->>0)::uuid'; size_expr := 'pg_column_size(t)';
    when 'profiles' then
      tbl := 'public.profiles'; cols := 't.user_id'; key_expr := 'jsonb_build_array(t.user_id)';
      cast_after := '($1->>0)::uuid'; size_expr := 'pg_column_size(t)';
    when 'user_data' then
      tbl := 'public.user_data'; cols := 't.user_id'; key_expr := 'jsonb_build_array(t.user_id)';
      cast_after := '($1->>0)::uuid';
      size_expr := 'pg_column_size(t) + pg_column_size(t.state) + pg_column_size(t.calls) + pg_column_size(t.settings)';
    when 'calls' then
      tbl := 'public.calls'; cols := 't.user_id, t.call_id'; key_expr := 'jsonb_build_array(t.user_id, t.call_id)';
      cast_after := '($1->>0)::uuid, ($1->>1)::text'; size_expr := 'pg_column_size(t)';
    when 'daily_backups' then
      tbl := 'public.daily_backups'; cols := 't.backup_date, t.user_id'; key_expr := 'jsonb_build_array(t.backup_date, t.user_id)';
      cast_after := '($1->>0)::date, ($1->>1)::uuid'; size_expr := 'pg_column_size(t) + pg_column_size(t.snapshot)';
    else raise exception 'EXPORT_PART_UNKNOWN' using errcode = '22023';
  end case;
  cast_last := replace(cast_after, '$1', '$2');

  -- First pass reads only keys and sizes, so a page stops at the byte budget
  -- (always at least one row) without turning every candidate row into JSON.
  for r in execute format(
    'select %s as k, (%s)::bigint as sz from %s t where $1 is null or (%s) > (%s) order by %s limit %s',
    key_expr, size_expr, tbl, cols, cast_after, cols, max_rows) using p_after
  loop
    if n > 0 and acc + r.sz > p_budget then more := true; exit; end if;
    n := n + 1; acc := acc + r.sz; last_key := r.k;
  end loop;
  if n = max_rows then more := true; end if;
  if n = 0 then return jsonb_build_object('rows', '[]'::jsonb, 'next', null); end if;

  execute format(
    'select coalesce(jsonb_agg(to_jsonb(t) order by %s), ''[]''::jsonb) from %s t where ($1 is null or (%s) > (%s)) and (%s) <= (%s)',
    cols, tbl, cols, cast_after, cols, cast_last) into page using p_after, last_key;
  return jsonb_build_object('rows', page, 'next', case when more then last_key end);
end $$;
revoke all on function public.export_recovery_page(text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.export_recovery_page(text, jsonb, integer) to service_role;

-- Same six pieces of schema_manifest as export_recovery_bundle, one per call.
create or replace function public.export_recovery_schema(p_part text)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare result jsonb;
begin
  case p_part
    when 'columns' then
      select jsonb_agg(to_jsonb(c)) into result from information_schema.columns c where table_schema = 'public';
    when 'auth_columns' then
      select jsonb_agg(to_jsonb(c)) into result from information_schema.columns c
        where table_schema = 'auth' and table_name in ('users', 'identities');
    when 'policies' then
      select jsonb_agg(to_jsonb(p)) into result from pg_policies p where schemaname = 'public';
    when 'indexes' then
      select jsonb_agg(to_jsonb(i)) into result from pg_indexes i where schemaname = 'public';
    when 'functions' then
      select jsonb_agg(jsonb_build_object('name', p.proname, 'definition', pg_get_functiondef(p.oid))) into result
        from pg_proc p join pg_namespace n on p.pronamespace = n.oid where n.nspname = 'public' and p.prokind = 'f';
    when 'jobs' then
      select jsonb_agg(jsonb_build_object('name', jobname, 'schedule', schedule, 'active', active)) into result from cron.job;
    else raise exception 'EXPORT_PART_UNKNOWN' using errcode = '22023';
  end case;
  return result;
end $$;
revoke all on function public.export_recovery_schema(text) from public, anon, authenticated;
grant execute on function public.export_recovery_schema(text) to service_role;
