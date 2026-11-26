-- ============================================================
-- Refine OS — Transactions + Waivers/Forms (matches WellnessLiving)
-- Run once in Supabase → SQL Editor.
-- ============================================================

-- Payment / purchase history
create table if not exists public.transactions (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid,
  client_name text,
  date        timestamptz default now(),
  item        text,          -- "10 Class Pack", "Account balance payment", "Drop-in — U13 Class"
  amount      numeric,       -- positive = charge/purchase, negative = refund
  type        text,          -- purchase | payment | refund | charge
  method      text,          -- "Card (Airwallex test)" | "Credit" | "Account balance"
  status      text default 'Paid',
  created_at  timestamptz default now()
);
create index if not exists tx_client_idx on public.transactions (client_id);
create index if not exists tx_date_idx on public.transactions (date);
alter table public.transactions enable row level security;
drop policy if exists "staff all tx" on public.transactions;
create policy "staff all tx" on public.transactions
  for all to authenticated using (true) with check (true);

-- Signed waivers / completed forms
create table if not exists public.client_forms (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid,
  client_name text,
  form_type   text,          -- "Liability Waiver" | "Media Release" | "Health Form"
  status      text default 'Signed',
  signed_name text,
  signed_at   timestamptz default now(),
  created_at  timestamptz default now()
);
create index if not exists cf_client_idx on public.client_forms (client_id);
alter table public.client_forms enable row level security;
drop policy if exists "staff all cf" on public.client_forms;
create policy "staff all cf" on public.client_forms
  for all to authenticated using (true) with check (true);

-- Coaches / staff email directory (for booking notifications)
create table if not exists public.coaches (
  id         uuid primary key default gen_random_uuid(),
  name       text,
  email      text,
  role       text,
  created_at timestamptz default now()
);
alter table public.coaches enable row level security;
drop policy if exists "staff all coaches" on public.coaches;
create policy "staff all coaches" on public.coaches
  for all to authenticated using (true) with check (true);

do $$ begin alter publication supabase_realtime add table public.transactions; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.client_forms; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.coaches; exception when duplicate_object then null; end $$;
