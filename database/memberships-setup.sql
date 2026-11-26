-- ============================================================
-- Refine OS — Recurring memberships (MRR engine)
-- Run once in Supabase → SQL Editor.
-- ============================================================
create table if not exists public.memberships (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid,
  client_name    text,
  client_email   text,
  plan_name      text,
  price          numeric default 0,
  interval       text default 'monthly',   -- monthly
  status         text default 'Active',     -- Active | Paused | Cancelled
  started        date default current_date,
  next_billing   date,                      -- next charge date
  last_charged   date,
  created_at     timestamptz default now()
);
create index if not exists mem_client_idx on public.memberships (client_id);
create index if not exists mem_status_idx on public.memberships (status);
alter table public.memberships enable row level security;
drop policy if exists "staff all memberships" on public.memberships;
create policy "staff all memberships" on public.memberships
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.memberships; exception when duplicate_object then null; end $$;
