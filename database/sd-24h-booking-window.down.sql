-- Down migration for database/sd-24h-booking-window.sql
-- Removes the San Diego booking-window triggers and helper functions only.
-- Does not change bookings, appointments, lesson requests, orders, or credits.

drop trigger if exists sd_24h_guard_booking on public.bookings;
drop trigger if exists sd_24h_guard_appointment on public.appointments;
drop trigger if exists sd_24h_guard_lesson_request on public.rb_lesson_requests;
drop trigger if exists sd_24h_guard_portal_order on public.portal_orders;

drop function if exists public.sd_24h_guard_booking();
drop function if exists public.sd_24h_guard_appointment();
drop function if exists public.sd_24h_guard_lesson_request();
drop function if exists public.sd_24h_guard_portal_order();
drop function if exists public.sd_class_active_booked(text, date);
drop function if exists public.sd_24h_bypass();
drop function if exists public.sd_within_24h(timestamptz);
drop function if exists public.sd_24h_window_message();
