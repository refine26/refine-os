-- ============================================================
-- Refine OS — Client logins + owner allowlist
-- Run AFTER rls-hardening-setup.sql, once in Supabase → SQL Editor.
--
-- - Owners (you + Kyle) always get FULL access to every profile.
-- - A logged-in person whose email matches a clients.email row (and is
--   not an owner or coach) can see ONLY their own data.
-- - No activation emails are sent by this — you create client auth
--   accounts whenever you're ready to launch.
-- ============================================================

-- ---------- Owner allowlist (always full admin) ----------
create table if not exists public.app_admins (
  email      text primary key,
  created_at timestamptz default now()
);
alter table public.app_admins enable row level security;
-- a signed-in user may check whether THEIR OWN email is an admin
drop policy if exists "read own admin" on public.app_admins;
create policy "read own admin" on public.app_admins for select to authenticated
  using ( lower(email) = lower(coalesce(auth.jwt() ->> 'email','')) );

-- >>> Seed the owners (edit these to your real login emails) <<<
insert into public.app_admins (email) values
  ('christian@refinetravelandevents.com'),
  ('kyle@refinesoccer.com')
on conflict (email) do nothing;

-- ---------- Role helpers (redefined to include admins + clients) ----------
create or replace function public.is_admin() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_admins a
                 where lower(a.email) = lower(coalesce(auth.jwt() ->> 'email','')));
$$;

create or replace function public.is_client() returns boolean
  language sql stable security definer set search_path = public as $$
  select (not public.is_admin())
     and exists (select 1 from public.clients c
                 where lower(c.email) = lower(coalesce(auth.jwt() ->> 'email','')));
$$;

create or replace function public.my_client_id() returns uuid
  language sql stable security definer set search_path = public as $$
  select c.id from public.clients c
  where lower(c.email) = lower(coalesce(auth.jwt() ->> 'email','')) limit 1;
$$;

create or replace function public.my_email() returns text
  language sql stable security definer set search_path = public as $$
  select lower(coalesce(auth.jwt() ->> 'email',''));
$$;

-- Staff = owners, OR any authenticated user who is NOT a coach and NOT a client.
create or replace function public.is_staff() returns boolean
  language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or ( auth.role() = 'authenticated'
           and not public.is_coach()
           and not public.is_client() );
$$;

-- ---------- Client self-access policies (additive; staff policies remain) ----------
drop policy if exists "client own row" on public.clients;
create policy "client own row" on public.clients for select to authenticated using ( id = my_client_id() );
drop policy if exists "client update own" on public.clients;
create policy "client update own" on public.clients for update to authenticated
  using ( id = my_client_id() ) with check ( id = my_client_id() );
-- allow a client to add their own family members (parent_id = themselves)
drop policy if exists "client add family" on public.clients;
create policy "client add family" on public.clients for insert to authenticated
  with check ( is_client() and parent_id = my_client_id() );

drop policy if exists "client own passes" on public.passes;
create policy "client own passes" on public.passes for all to authenticated
  using ( lower(email) = my_email() ) with check ( lower(email) = my_email() );

drop policy if exists "client own bookings" on public.bookings;
create policy "client own bookings" on public.bookings for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own appts" on public.appointments;
create policy "client own appts" on public.appointments for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own tx" on public.transactions;
create policy "client own tx" on public.transactions for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own pm" on public.payment_methods;
create policy "client own pm" on public.payment_methods for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own memberships" on public.memberships;
create policy "client own memberships" on public.memberships for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own forms" on public.client_forms;
create policy "client own forms" on public.client_forms for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own messages" on public.messages;
create policy "client own messages" on public.messages for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own enroll" on public.enrollments;
create policy "client own enroll" on public.enrollments for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own feedback" on public.session_feedback;
create policy "client own feedback" on public.session_feedback for all to authenticated
  using ( client_id = my_client_id() ) with check ( client_id = my_client_id() );

drop policy if exists "client own referrals" on public.referrals;
create policy "client own referrals" on public.referrals for all to authenticated
  using ( referrer_id = my_client_id() ) with check ( referrer_id = my_client_id() );

-- gift cards: a client may create one and redeem by code (codes are secret/random)
drop policy if exists "client gift cards" on public.gift_cards;
create policy "client gift cards" on public.gift_cards for all to authenticated
  using ( is_client() ) with check ( is_client() );

-- read-only catalog access for clients
drop policy if exists "client read products" on public.products;
create policy "client read products" on public.products for select to authenticated using ( true );
-- (classes, programs, announcements already readable by any authenticated user)

-- ============================================================
-- NOTE: This does not create any client logins or send emails.
-- When you're ready to launch, create client auth users (Supabase →
-- Authentication) using each client's email, or send activation invites.
-- ============================================================
