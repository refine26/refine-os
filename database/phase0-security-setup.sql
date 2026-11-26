-- ============================================================
-- Refine OS — PHASE 0 SECURITY (authoritative RLS)
-- Addresses Grok report items #1 and #3.
--
-- Run this ONCE in Supabase → SQL Editor, AFTER all the feature setup
-- files. It SUPERSEDES rls-hardening-setup.sql, client-logins-setup.sql
-- and viewer-setup.sql — it is now the single source of truth for RLS.
--
-- Safe to run over an existing database. Every policy is guarded so tables
-- you never created (e.g. push_subscriptions) are simply skipped.
-- ============================================================

-- ---------- Helper: create a policy only if its table exists ----------
create or replace function public._mkpol(p_table text, p_name text, p_sql text) returns void
  language plpgsql as $fn$
  begin
    if exists (select 1 from information_schema.tables where table_schema='public' and table_name=p_table) then
      execute format('alter table public.%I enable row level security', p_table);
      execute format('drop policy if exists %I on public.%I', p_name, p_table);
      execute p_sql;
    end if;
  end $fn$;

-- ---------- Allow-lists ----------
create table if not exists public.app_admins (
  email text primary key, created_at timestamptz default now());
insert into public.app_admins (email) values
  ('christian@refinetravelandevents.com'),
  ('kyle@refinesoccer.com')
on conflict (email) do nothing;

create table if not exists public.app_staff (
  email text primary key,
  role  text default 'staff',           -- manager | front_desk | staff
  created_at timestamptz default now());
-- >>> Add your non-owner staff logins here (managers, front desk). <<<
-- insert into public.app_staff (email, role) values ('frontdesk@refinesoccer.com','front_desk') on conflict do nothing;

create table if not exists public.app_viewers (
  email text primary key, created_at timestamptz default now());
insert into public.app_viewers (email) values ('jt@limitless.tech')
on conflict (email) do nothing;

alter table public.app_admins  enable row level security;
alter table public.app_staff   enable row level security;
alter table public.app_viewers enable row level security;
do $$ declare r text; begin
  foreach r in array array['app_admins','app_staff','app_viewers']::text[] loop
    execute format('drop policy if exists %I on public.%I', 'read own '||r, r);
    execute format($p$create policy %I on public.%I for select to authenticated
      using ( lower(email) = lower(coalesce(auth.jwt() ->> 'email','')) )$p$, 'read own '||r, r);
  end loop;
end $$;

-- ---------- Role helpers ----------
create or replace function public.is_admin() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_admins a
    where lower(a.email) = lower(coalesce(auth.jwt() ->> 'email',''))); $$;

create or replace function public.is_viewer() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_viewers v
    where lower(v.email) = lower(coalesce(auth.jwt() ->> 'email',''))); $$;

create or replace function public.is_coach() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.coaches c
    where c.coach_only is true
      and lower(c.auth_email) = lower(coalesce(auth.jwt() ->> 'email',''))); $$;

create or replace function public.coach_name() returns text
  language sql stable security definer set search_path = public as $$
  select c.name from public.coaches c
  where lower(c.auth_email) = lower(coalesce(auth.jwt() ->> 'email','')) limit 1; $$;

create or replace function public.is_client() returns boolean
  language sql stable security definer set search_path = public as $$
  select (not public.is_admin())
     and exists (select 1 from public.clients c
       where lower(c.email) = lower(coalesce(auth.jwt() ->> 'email',''))); $$;

create or replace function public.my_client_id() returns uuid
  language sql stable security definer set search_path = public as $$
  select c.id from public.clients c
  where lower(c.email) = lower(coalesce(auth.jwt() ->> 'email','')) limit 1; $$;

create or replace function public.my_email() returns text
  language sql stable security definer set search_path = public as $$
  select lower(coalesce(auth.jwt() ->> 'email','')); $$;

-- THE FIX (#1): default-deny. Staff = owner OR explicit allow-list ONLY.
create or replace function public.is_staff() returns boolean
  language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or ( auth.role() = 'authenticated'
           and not public.is_viewer()
           and exists (select 1 from public.app_staff s
             where lower(s.email) = lower(coalesce(auth.jwt() ->> 'email','')))); $$;

-- ---------- Reset + baseline staff policy on every managed table (#3) ----------
do $$
declare t text; p record;
begin
  foreach t in array array[
    'clients','passes','transactions','payment_methods','memberships','client_notes',
    'points_log','referrals','broadcasts','gift_cards','web_leads','client_forms',
    'enrollments','messages','session_feedback','waitlist','bookings','appointments',
    'classes','coaches','coach_availability','coach_timeoff','products','announcements',
    'programs','push_subscriptions','custom_forms','form_responses','wl_mirror','app_state'
  ] loop
    if exists (select 1 from information_schema.tables where table_schema='public' and table_name=t) then
      execute format('alter table public.%I enable row level security', t);
      for p in (select policyname from pg_policies where schemaname='public' and tablename=t) loop
        execute format('drop policy if exists %I on public.%I', p.policyname, t);
      end loop;
      execute format('create policy %I on public.%I for all to authenticated using (is_staff()) with check (is_staff())', 'staff all '||t, t);
    end if;
  end loop;
end $$;

-- ---------- Additive: client self-access (guarded) ----------
select public._mkpol('clients','client own row',      $$create policy "client own row" on public.clients for select to authenticated using ( id = my_client_id() or parent_id = my_client_id() )$$);
select public._mkpol('clients','client update own',   $$create policy "client update own" on public.clients for update to authenticated using ( id = my_client_id() ) with check ( id = my_client_id() )$$);
select public._mkpol('clients','client add family',   $$create policy "client add family" on public.clients for insert to authenticated with check ( is_client() and parent_id = my_client_id() )$$);
-- A brand-new signed-in user may create THEIR OWN client record (email = their login, no parent).
select public._mkpol('clients','client create self',  $$create policy "client create self" on public.clients for insert to authenticated with check ( lower(email) = my_email() and parent_id is null )$$);
select public._mkpol('passes','client own passes',    $$create policy "client own passes" on public.passes for select to authenticated using ( lower(email) = my_email() )$$);
select public._mkpol('transactions','client own tx',  $$create policy "client own tx" on public.transactions for select to authenticated using ( client_id = my_client_id() )$$);
select public._mkpol('payment_methods','client own pm', $$create policy "client own pm" on public.payment_methods for all to authenticated using ( client_id = my_client_id() ) with check ( client_id = my_client_id() )$$);
select public._mkpol('memberships','client own memb', $$create policy "client own memb" on public.memberships for select to authenticated using ( client_id = my_client_id() )$$);
select public._mkpol('points_log','client read points', $$create policy "client read points" on public.points_log for select to authenticated using ( client_id = my_client_id() )$$);
select public._mkpol('referrals','client own referr', $$create policy "client own referr" on public.referrals for all to authenticated using ( referrer_id = my_client_id() ) with check ( referrer_id = my_client_id() )$$);
select public._mkpol('client_forms','client own forms', $$create policy "client own forms" on public.client_forms for all to authenticated using ( client_id = my_client_id() ) with check ( client_id = my_client_id() )$$);
select public._mkpol('messages','client own msgs',    $$create policy "client own msgs" on public.messages for all to authenticated using ( client_id = my_client_id() ) with check ( client_id = my_client_id() )$$);
select public._mkpol('enrollments','client own enroll', $$create policy "client own enroll" on public.enrollments for all to authenticated using ( client_id = my_client_id() ) with check ( client_id = my_client_id() )$$);
select public._mkpol('session_feedback','client own feedback', $$create policy "client own feedback" on public.session_feedback for select to authenticated using ( client_id = my_client_id() )$$);
select public._mkpol('bookings','client own bookings', $$create policy "client own bookings" on public.bookings for all to authenticated using ( client_id = my_client_id() ) with check ( client_id = my_client_id() )$$);
select public._mkpol('appointments','client own appts', $$create policy "client own appts" on public.appointments for all to authenticated using ( client_id = my_client_id() ) with check ( client_id = my_client_id() )$$);
select public._mkpol('waitlist','client own waitlist', $$create policy "client own waitlist" on public.waitlist for all to authenticated using ( client_id = my_client_id() or lower(client_email) = my_email() ) with check ( client_id = my_client_id() or lower(client_email) = my_email() )$$);
select public._mkpol('push_subscriptions','client own push', $$create policy "client own push" on public.push_subscriptions for all to authenticated using ( client_id = my_client_id() ) with check ( client_id = my_client_id() )$$);
select public._mkpol('gift_cards','client make gift', $$create policy "client make gift" on public.gift_cards for insert to authenticated with check ( is_client() )$$);

-- ---------- Additive: coach scoped access (guarded) ----------
select public._mkpol('coaches','coach read self',    $$create policy "coach read self" on public.coaches for select to authenticated using ( lower(auth_email) = my_email() )$$);
select public._mkpol('coach_availability','coach own avail', $$create policy "coach own avail" on public.coach_availability for all to authenticated using ( is_coach() and coach = coach_name() ) with check ( is_coach() and coach = coach_name() )$$);
select public._mkpol('coach_timeoff','coach own timeoff', $$create policy "coach own timeoff" on public.coach_timeoff for all to authenticated using ( is_coach() and coach = coach_name() ) with check ( is_coach() and coach = coach_name() )$$);
select public._mkpol('appointments','coach own appts', $$create policy "coach own appts" on public.appointments for all to authenticated using ( is_coach() and coach = coach_name() ) with check ( is_coach() and coach = coach_name() )$$);
select public._mkpol('session_feedback','coach own feedback', $$create policy "coach own feedback" on public.session_feedback for all to authenticated using ( is_coach() and coach = coach_name() ) with check ( is_coach() and coach = coach_name() )$$);
select public._mkpol('bookings','coach class bookings', $$create policy "coach class bookings" on public.bookings for all to authenticated using ( is_coach() and exists (select 1 from public.classes c where ('dbc'||c.id::text)=bookings.class_id and c.coach ilike '%'||coach_name()||'%') ) with check ( is_coach() and exists (select 1 from public.classes c where ('dbc'||c.id::text)=bookings.class_id and c.coach ilike '%'||coach_name()||'%') )$$);

-- ---------- Additive: shared reads, anon (guarded) ----------
select public._mkpol('classes','read classes auth',   $$create policy "read classes auth" on public.classes for select to authenticated using ( true )$$);
select public._mkpol('products','read products auth', $$create policy "read products auth" on public.products for select to authenticated using ( true )$$);
select public._mkpol('programs','read programs auth', $$create policy "read programs auth" on public.programs for select to authenticated using ( true )$$);
select public._mkpol('announcements','read ann auth', $$create policy "read ann auth" on public.announcements for select to authenticated using ( true )$$);
select public._mkpol('products','anon read products', $$create policy "anon read products" on public.products for select to anon using ( coalesce(active,true) )$$);
select public._mkpol('programs','anon read programs', $$create policy "anon read programs" on public.programs for select to anon using ( true )$$);
select public._mkpol('web_leads','anon insert leads', $$create policy "anon insert leads" on public.web_leads for insert to anon with check ( true )$$);

-- ---------- Additive: viewer read-only (guarded) ----------
do $$
declare t text;
begin
  foreach t in array array[
    'clients','passes','transactions','payment_methods','memberships','client_notes',
    'points_log','referrals','broadcasts','gift_cards','web_leads','client_forms',
    'enrollments','messages','session_feedback','waitlist','bookings','appointments',
    'classes','coaches','coach_availability','coach_timeoff','products','announcements',
    'programs','push_subscriptions','custom_forms','form_responses','wl_mirror'
  ] loop
    perform public._mkpol(t, 'viewer read '||t,
      format('create policy %I on public.%I for select to authenticated using (is_viewer())', 'viewer read '||t, t));
  end loop;
end $$;

-- ---------- Booking reliability foundations (report #5) ----------
create or replace function public.booked_count(p_class_id text, p_date date) returns integer
  language sql stable security definer set search_path = public as $$
  select count(*)::int from public.bookings
   where class_id = p_class_id and class_date = p_date
     and coalesce(status,'') <> 'Cancelled'; $$;
grant execute on function public.booked_count(text, date) to authenticated, anon;

create unique index if not exists bookings_no_dupe
  on public.bookings (class_id, class_date, client_id)
  where coalesce(status,'') <> 'Cancelled';

-- ============================================================
-- AFTER RUNNING: Supabase → Advisors → Security Advisor; confirm no warnings.
-- Add staff:  insert into app_staff(email,role) values ('x@y.com','front_desk');
-- ============================================================
