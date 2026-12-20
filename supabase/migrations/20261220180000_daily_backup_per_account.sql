-- Copia diaria: una cuenta que falle ya no frena a las demás.
-- Antes create_daily_backup() hacía UN solo insert ... select con todas las cuentas: si una fallaba
-- (por ejemplo un jsonb enorme), la función entera fallaba y NINGUNA cuenta quedaba respaldada ese día.
-- Ahora cada cuenta se copia en su propio bloque con manejo de errores. La que falle conserva su copia
-- anterior (se guardan 30 días) y queda anotada en public.app_errors (kind 'daily_backup') y en el
-- registro de Postgres; las demás se respaldan normal.
-- Qué NO cambia: el contenido de la copia (state, settings, calls, event_months, schema_version,
-- backed_up_at), el horario del trabajo programado, los permisos (solo service_role) ni los 30 días.
-- Qué NO borra: este archivo solo reemplaza la función; no toca copias ni datos. El borrado de copias de
-- más de 30 días ya estaba dentro de la función y sigue igual.

create or replace function public.create_daily_backup()
returns void language plpgsql security definer set search_path = public as $$
declare
  account record;
begin
  for account in select user_id from public.user_data loop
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
      where d.user_id = account.user_id
      on conflict (backup_date, user_id) do update set snapshot = excluded.snapshot, created_at = now();
    exception when others then
      raise warning 'create_daily_backup: la cuenta % falló: %', account.user_id, sqlerrm;
      begin
        insert into public.app_errors (kind, message, path)
        values ('daily_backup', left('La copia diaria de una cuenta falló: ' || sqlerrm, 500), account.user_id::text);
      exception when others then
        null;
      end;
    end;
  end loop;
  delete from public.daily_backups where backup_date < current_date - 30;
end;
$$;
revoke all on function public.create_daily_backup() from public, anon, authenticated;
grant execute on function public.create_daily_backup() to service_role;

select 'LISTO' as resultado;
