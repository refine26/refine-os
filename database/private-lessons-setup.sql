-- ============================================================
-- Refine OS — Private lessons: coach availability + appointments
-- Run once in Supabase → SQL Editor.
-- ============================================================

-- Recurring weekly availability windows per coach
create table if not exists public.coach_availability (
  id          uuid primary key default gen_random_uuid(),
  coach       text,
  day_of_week int,            -- 0=Sun .. 6=Sat
  start_time  text,           -- "15:00"
  end_time    text,           -- "19:00"
  location    text,
  lesson_type text default 'private',  -- private | private_gk
  slot_min    int default 30, -- slot length in minutes
  created_at  timestamptz default now()
);
create index if not exists ca_coach_idx on public.coach_availability (coach);
alter table public.coach_availability enable row level security;
drop policy if exists "staff all avail" on public.coach_availability;
create policy "staff all avail" on public.coach_availability
  for all to authenticated using (true) with check (true);

-- Booked private-lesson appointments
create table if not exists public.appointments (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid,
  client_name text,
  coach       text,
  date        date,
  start_time  text,
  end_time    text,
  lesson_type text default 'private',  -- private | private_gk
  location    text,
  pass_id     uuid,          -- credit drawn (null = paid/drop-in)
  status      text default 'Booked',   -- Booked | Attended | No-show | Cancelled
  created_at  timestamptz default now()
);
create index if not exists appt_coach_idx on public.appointments (coach, date);
create index if not exists appt_client_idx on public.appointments (client_id);
alter table public.appointments enable row level security;
drop policy if exists "staff all appts" on public.appointments;
create policy "staff all appts" on public.appointments
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.coach_availability; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.appointments; exception when duplicate_object then null; end $$;
