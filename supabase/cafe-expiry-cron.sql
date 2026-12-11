-- "Invítame un café" — correo post-vencimiento, todos los días a las 13:00 UTC
-- (10:00 Chile en verano / 09:00 en invierno). pg_cron + pg_net, mismo patrón
-- que examen-mantenimiento.
--
-- Antes de ejecutar: guardar en Vault el mismo valor del secreto CAFE_CRON_SECRET
-- de la Edge Function:
--   select vault.create_secret('<CAFE_CRON_SECRET>', 'cafe_cron_secret');

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('cafe-expiry-email')
 where exists (select 1 from cron.job where jobname = 'cafe-expiry-email');

select cron.schedule('cafe-expiry-email', '0 13 * * *', $$
  select net.http_post(
    url     := 'https://rdnniehpsdforkfngwrf.supabase.co/functions/v1/cafe-expiry-email',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cafe_cron_secret')),
    body    := '{"mode":"send"}'::jsonb,
    timeout_milliseconds := 60000
  );
$$);
