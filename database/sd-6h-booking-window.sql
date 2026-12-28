-- Update the live San Diego client booking window from 24 hours to 6 hours.
-- DO NOT RUN on production until approved.
-- Safe to re-run. Does not drop triggers, rewrite bookings, or change credits.
-- Function and trigger names stay sd_24h / sd_within_24h so the existing guards keep working.
--
-- Kansas City is unchanged. Staff and admin bookings stay unblocked.
-- Cancellation / late-cancel hours are not changed by this file.
-- Lesson-request min_notice_hours is a separate setting and is not changed here.

create or replace function public.sd_24h_window_message()
returns text
language sql
immutable
as $$
  select 'This is within our 6-hour booking period. If you would like to book into this session, please text or call (785) 260-4474.';
$$;

create or replace function public.sd_within_24h(p_start timestamptz)
returns boolean
language sql
stable
as $$
  select p_start is not null and p_start < now() + interval '6 hours';
$$;
