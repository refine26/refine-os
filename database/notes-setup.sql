-- ============================================================
-- Refine OS — Client notes / activity log
-- Run once in Supabase → SQL Editor.
-- ============================================================
create table if not exists public.client_notes (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid,
  body        text,
  category    text default 'Note',   -- Note | Call | Injury | Follow-up | Billing | Flag
  pinned      boolean default false,
  author      text,
  created_at  timestamptz default now()
);
create index if not exists cn_client_idx on public.client_notes (client_id);
alter table public.client_notes enable row level security;
drop policy if exists "staff all notes" on public.client_notes;
create policy "staff all notes" on public.client_notes
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.client_notes; exception when duplicate_object then null; end $$;
