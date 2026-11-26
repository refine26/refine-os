-- ============================================================
-- Refine OS — Check-in / attendance status on bookings
-- Run once in Supabase → SQL Editor.
-- ============================================================
alter table public.bookings
  add column if not exists status        text default 'Booked',  -- Booked | Attended | No-show | Late-cancel
  add column if not exists checked_in_at timestamptz;

-- Email broadcast log (announcements / campaigns)
create table if not exists public.broadcasts (
  id          uuid primary key default gen_random_uuid(),
  subject     text,
  body        text,
  segment     text,          -- all | members | low_balance | owes
  recipients  int default 0,
  sent_by     text,
  created_at  timestamptz default now()
);
alter table public.broadcasts enable row level security;
drop policy if exists "staff all broadcasts" on public.broadcasts;
create policy "staff all broadcasts" on public.broadcasts
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.broadcasts; exception when duplicate_object then null; end $$;
