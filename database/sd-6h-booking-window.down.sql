-- Down migration for database/sd-6h-booking-window.sql
-- Restores the previous San Diego 24-hour client booking window.
-- Does not drop triggers or change bookings, appointments, lesson requests, orders, or credits.

create or replace function public.sd_24h_window_message()
returns text
language sql
immutable
as $$
  select 'This is within our 24-hour booking period. If you would like to book into this session, please text or call (785) 260-4474.';
$$;

create or replace function public.sd_within_24h(p_start timestamptz)
returns boolean
language sql
stable
as $$
  select p_start is not null and p_start < now() + interval '24 hours';
$$;
