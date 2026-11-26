-- Refine OS — coach pay rate (for the Earnings view). Run once in Supabase → SQL Editor.
alter table public.coaches add column if not exists rate numeric default 0;  -- $ per session
