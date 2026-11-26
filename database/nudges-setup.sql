-- Refine OS — track last re-engagement nudge per pass (avoid repeat emails). Run once.
alter table public.passes add column if not exists last_nudge date;
