-- Sonda del monitor: un número de envío repetido ya no la frena.
-- El contador de envíos de pg_net puede volver atrás (visto el 21-dic-2026: contador en 223 con
-- números guardados hasta 20284). La sonda chocaba con un número guardado, no salía y /api/health
-- quedaba en rojo. Ahora la fila vieja con ese número se reemplaza por la sonda nueva.
-- Qué NO cambia: la dirección, la llave, el horario, los permisos ni los 7 días de historial.
-- Qué NO borra: solo reemplaza la función; no toca llamadas, copias ni datos.

create or replace function public.queue_operation_probe()
returns bigint language plpgsql security definer set search_path = public, pg_catalog as $$
declare token text; request bigint;
begin
  select decrypted_secret into token from vault.decrypted_secrets where name='propio-operations-token' limit 1;
  if token is null then raise exception 'OPERATIONS_TOKEN_NOT_CONFIGURED'; end if;
  request := net.http_get(
    url := 'https://propio-shift-tracker.vercel.app/api/operations?mode=monitor',
    headers := jsonb_build_object('Authorization','Bearer ' || token), timeout_milliseconds := 15000
  );
  insert into public.operation_http_requests(request_id) values(request)
  on conflict (request_id) do update set queued_at = clock_timestamp(), processed = false;
  return request;
end $$;
revoke all on function public.queue_operation_probe() from public, anon, authenticated;
grant execute on function public.queue_operation_probe() to service_role;

select 'LISTO' as resultado;
