-- ============================================================
-- Refine OS — FIX ACCESS: make every current login a full admin
-- and repair the role helper functions so the client table loads.
-- Safe in beta (no client logins exist yet, so every auth user is staff).
-- Run in Supabase → SQL Editor, then reload the app.
-- ============================================================

-- 1) Make sure the columns the role functions rely on exist
alter table public.coaches
  add column if not exists auth_email text,
  add column if not exists coach_only boolean default true;

-- 2) Owner allowlist table
create table if not exists public.app_admins (
  email text primary key,
  created_at timestamptz default now()
);
alter table public.app_admins enable row level security;
drop policy if exists "read own admin" on public.app_admins;
create policy "read own admin" on public.app_admins for select to authenticated
  using ( lower(email) = lower(coalesce(auth.jwt() ->> 'email','')) );

-- 3) Every EXISTING login becomes an admin (full access to all profiles).
--    (In beta only you + staff have logins, so this is safe. Remove a row
--     later if you ever add a non-admin login.)
insert into public.app_admins (email)
  select distinct lower(email) from auth.users where email is not null
on conflict (email) do nothing;

-- 4) (Re)create the role helpers defensively
create or replace function public.is_admin() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_admins a
                 where lower(a.email) = lower(coalesce(auth.jwt() ->> 'email','')));
$$;
create or replace function public.is_coach() returns boolean
  language sql stable security definer set search_path = public as $$
  select (not public.is_admin()) and exists (
    select 1 from public.coaches c
    where c.coach_only is true
      and lower(coalesce(c.auth_email,'')) = lower(coalesce(auth.jwt() ->> 'email',''))
  );
$$;
create or replace function public.is_client() returns boolean
  language sql stable security definer set search_path = public as $$
  select (not public.is_admin()) and (not public.is_coach()) and exists (
    select 1 from public.clients c
    where lower(coalesce(c.email,'')) = lower(coalesce(auth.jwt() ->> 'email',''))
  );
$$;
create or replace function public.is_staff() returns boolean
  language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or ( auth.role() = 'authenticated'
           and not public.is_coach()
           and not public.is_client() );
$$;

-- 5) Make sure the clients table has a working staff policy
alter table public.clients enable row level security;
drop policy if exists "staff all clients" on public.clients;
drop policy if exists "staff only clients" on public.clients;
create policy "staff only clients" on public.clients for all to authenticated
  using ( is_staff() ) with check ( is_staff() );
