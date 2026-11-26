-- ============================================================
-- Refine OS — Post-session review requests (flags to avoid duplicate emails)
-- Run once in Supabase → SQL Editor.
-- ============================================================
alter table public.bookings     add column if not exists review_requested boolean default false;
alter table public.appointments add column if not exists review_requested boolean default false;
