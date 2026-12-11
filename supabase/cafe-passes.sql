-- "Invítame un café" — registro de pases Pro de 5 días (dic-2026).
-- flow-webhook inserta una fila por cada café pagado; la Edge Function
-- cafe-expiry-email (cron diario, ver cafe-expiry-cron.sql) manda el correo
-- "esperamos que te haya servido → pásate a Pro Anual" cuando el pase vence
-- y el usuario NO extendió su Pro con otra compra.
-- Idempotente.

create table if not exists public.cafe_passes (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  flow_order    text unique,                 -- commerceOrder de Flow (evita duplicados si Flow reintenta el webhook)
  granted_at    timestamptz not null default now(),
  expires_at    timestamptz not null,        -- plan_expires_at resultante tras sumar los 5 días
  notified_at   timestamptz,                 -- cuándo se procesó (enviado u omitido)
  skipped_reason text                        -- null = correo enviado; si no, por qué se omitió
);

create index if not exists cafe_passes_pending_idx
  on public.cafe_passes (expires_at) where notified_at is null;

-- Solo la usa service_role (webhook + cron). RLS activo sin políticas = cerrada
-- para anon/authenticated.
alter table public.cafe_passes enable row level security;
revoke all on public.cafe_passes from anon, authenticated;
