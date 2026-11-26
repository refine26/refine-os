-- ============================================================
-- Refine OS — Rewards points & Referrals
-- Run once in Supabase → SQL Editor.
-- ============================================================
alter table public.clients
  add column if not exists rewards_points int default 0;

-- Referrals: a client refers a friend; both earn when the friend joins
create table if not exists public.referrals (
  id             uuid primary key default gen_random_uuid(),
  referrer_id    uuid,
  referrer_name  text,
  friend_name    text,
  friend_email   text,
  friend_phone   text,
  status         text default 'Invited',   -- Invited | Joined | Rewarded
  created_at     timestamptz default now()
);
create index if not exists ref_referrer_idx on public.referrals (referrer_id);
alter table public.referrals enable row level security;
drop policy if exists "staff all referrals" on public.referrals;
create policy "staff all referrals" on public.referrals
  for all to authenticated using (true) with check (true);

-- Points ledger (audit of every points change)
create table if not exists public.points_log (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid,
  points      int,            -- + earned, - redeemed
  reason      text,
  created_at  timestamptz default now()
);
create index if not exists pl_client_idx on public.points_log (client_id);
alter table public.points_log enable row level security;
drop policy if exists "staff all points" on public.points_log;
create policy "staff all points" on public.points_log
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.referrals; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.points_log; exception when duplicate_object then null; end $$;
