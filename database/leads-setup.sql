-- ============================================================
-- Refine OS — Web leads (public "Book a Free Intro" form)
-- Run once in Supabase → SQL Editor.
-- ============================================================
create table if not exists public.web_leads (
  id          uuid primary key default gen_random_uuid(),
  name        text,
  email       text,
  phone       text,
  player_age  text,
  interest    text,
  location    text,
  message     text,
  source      text default 'Website',
  stage       text default 'New',    -- New | Contacted | Trial Booked | Won | Lost
  created_at  timestamptz default now()
);
create index if not exists wl_stage_idx on public.web_leads (stage);
alter table public.web_leads enable row level security;

-- Anyone (not signed in) can SUBMIT a lead from the public page
drop policy if exists "anon insert leads" on public.web_leads;
create policy "anon insert leads" on public.web_leads
  for insert to anon with check (true);
-- Staff can read/manage all leads
drop policy if exists "staff all leads" on public.web_leads;
create policy "staff all leads" on public.web_leads
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.web_leads; exception when duplicate_object then null; end $$;
