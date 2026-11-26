-- ============================================================
-- Refine OS — Waitlists (auto-capture when classes fill up)
-- Run once in Supabase → SQL Editor.
-- ============================================================
create table if not exists public.waitlist (
  id          uuid primary key default gen_random_uuid(),
  class_id    text,
  class_date  date,
  class_name  text,
  client_id   uuid,
  client_name text,
  client_email text,
  created_at  timestamptz default now()
);
create index if not exists wl_class_idx on public.waitlist (class_id, class_date);
alter table public.waitlist enable row level security;
drop policy if exists "staff all waitlist" on public.waitlist;
create policy "staff all waitlist" on public.waitlist
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.waitlist; exception when duplicate_object then null; end $$;
