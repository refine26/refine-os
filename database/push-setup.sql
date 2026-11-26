-- Refine OS — Web push subscriptions. Run once in Supabase → SQL Editor.
create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid,
  endpoint    text unique,
  subscription jsonb,
  created_at  timestamptz default now()
);
create index if not exists ps_client_idx on public.push_subscriptions (client_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists "staff all push" on public.push_subscriptions;
create policy "staff all push" on public.push_subscriptions for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "client own push" on public.push_subscriptions;
create policy "client own push" on public.push_subscriptions for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );
