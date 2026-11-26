-- ============================================================
-- Refine OS — Coach time off (date exceptions to recurring hours)
-- Run once in Supabase → SQL Editor.
-- ============================================================
create table if not exists public.coach_timeoff (
  id          uuid primary key default gen_random_uuid(),
  coach       text,
  date        date,
  reason      text,
  created_at  timestamptz default now()
);
create index if not exists cto_coach_idx on public.coach_timeoff (coach, date);
alter table public.coach_timeoff enable row level security;
drop policy if exists "staff all timeoff" on public.coach_timeoff;
create policy "staff all timeoff" on public.coach_timeoff
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.coach_timeoff; exception when duplicate_object then null; end $$;
