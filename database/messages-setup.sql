-- ============================================================
-- Refine OS — Two-way messaging (staff <-> client)
-- Run once in Supabase → SQL Editor.
-- ============================================================
create table if not exists public.messages (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid,
  client_name text,
  sender      text,            -- 'staff' | 'client'
  body        text,
  read_staff  boolean default false,  -- has staff read it
  read_client boolean default false,  -- has client read it
  created_at  timestamptz default now()
);
create index if not exists msg_client_idx on public.messages (client_id, created_at);
alter table public.messages enable row level security;
drop policy if exists "staff all messages" on public.messages;
create policy "staff all messages" on public.messages
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.messages; exception when duplicate_object then null; end $$;
