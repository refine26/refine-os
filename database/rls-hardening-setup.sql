-- ============================================================
-- Refine OS — Row-Level Security hardening
-- Staff (owners) keep full access automatically. Coaches (rows in
-- public.coaches with coach_only = true AND a matching auth_email)
-- are restricted to only their own classes, lessons, availability,
-- and feedback. All client PII, payments, notes, messaging, etc.
-- become staff-only.
--
-- SAFE: anyone NOT registered as a coach is treated as staff, so your
-- existing logins are unaffected. Reversible — see the bottom note.
-- Run once in Supabase → SQL Editor.
-- ============================================================

-- ---------- Role helper functions ----------
-- SECURITY DEFINER so they can read public.coaches without tripping its RLS.
create or replace function public.is_coach() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.coaches c
    where c.coach_only is true
      and lower(c.auth_email) = lower(coalesce(auth.jwt() ->> 'email',''))
  );
$$;

create or replace function public.coach_name() returns text
  language sql stable security definer set search_path = public as $$
  select c.name from public.coaches c
  where lower(c.auth_email) = lower(coalesce(auth.jwt() ->> 'email',''))
  limit 1;
$$;

create or replace function public.is_staff() returns boolean
  language sql stable security definer set search_path = public as $$
  select (auth.role() = 'authenticated') and not public.is_coach();
$$;

-- ---------- STAFF-ONLY tables (coaches get no access) ----------
do $$
declare t text;
begin
  foreach t in array array[
    'clients','passes','transactions','payment_methods','memberships',
    'client_notes','points_log','referrals','broadcasts','gift_cards',
    'web_leads','client_forms','enrollments','messages'
  ] loop
    execute format('alter table public.%I enable row level security;', t);
    -- drop the old permissive policies by their known names (ignore if absent)
    execute format('drop policy if exists %I on public.%I;', 'staff all '||t, t);
  end loop;
end $$;

-- recreate each as staff-only (explicit, clear names)
drop policy if exists "staff only clients" on public.clients;
create policy "staff only clients" on public.clients for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only passes" on public.passes;
create policy "staff only passes" on public.passes for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only transactions" on public.transactions;
create policy "staff only transactions" on public.transactions for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only payment_methods" on public.payment_methods;
create policy "staff only payment_methods" on public.payment_methods for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only memberships" on public.memberships;
create policy "staff only memberships" on public.memberships for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only client_notes" on public.client_notes;
create policy "staff only client_notes" on public.client_notes for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only points_log" on public.points_log;
create policy "staff only points_log" on public.points_log for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only referrals" on public.referrals;
create policy "staff only referrals" on public.referrals for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only broadcasts" on public.broadcasts;
create policy "staff only broadcasts" on public.broadcasts for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only gift_cards" on public.gift_cards;
create policy "staff only gift_cards" on public.gift_cards for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only web_leads" on public.web_leads;
create policy "staff only web_leads" on public.web_leads for all to authenticated using (is_staff()) with check (is_staff());
-- keep the public (anon) insert for the website intro form
drop policy if exists "anon insert leads" on public.web_leads;
create policy "anon insert leads" on public.web_leads for insert to anon with check (true);
drop policy if exists "staff only client_forms" on public.client_forms;
create policy "staff only client_forms" on public.client_forms for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only enrollments" on public.enrollments;
create policy "staff only enrollments" on public.enrollments for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "staff only messages" on public.messages;
create policy "staff only messages" on public.messages for all to authenticated using (is_staff()) with check (is_staff());

-- products: staff manage, everyone (incl. anon) can read active
drop policy if exists "staff all products" on public.products;
drop policy if exists "staff only products" on public.products;
create policy "staff only products" on public.products for all to authenticated using (is_staff()) with check (is_staff());
-- (existing "anon read products" stays)

-- announcements: staff manage; any authenticated (incl. coaches) may read
drop policy if exists "staff all ann" on public.announcements;
drop policy if exists "staff manage ann" on public.announcements;
create policy "staff manage ann" on public.announcements for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "read ann" on public.announcements;
create policy "read ann" on public.announcements for select to authenticated using (true);

-- programs: staff manage; authenticated + anon read (existing anon policy stays)
drop policy if exists "staff all programs" on public.programs;
drop policy if exists "staff manage programs" on public.programs;
create policy "staff manage programs" on public.programs for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "read programs auth" on public.programs;
create policy "read programs auth" on public.programs for select to authenticated using (true);

-- ---------- COACH-ACCESSIBLE tables (scoped) ----------

-- classes: staff write; anyone authenticated reads (needed for schedule)
drop policy if exists "staff all classes" on public.classes;
drop policy if exists "staff write classes" on public.classes;
create policy "staff write classes" on public.classes for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "read classes" on public.classes;
create policy "read classes" on public.classes for select to authenticated using (true);

-- coaches: staff manage all; a coach may read their own row
drop policy if exists "staff all coaches" on public.coaches;
drop policy if exists "staff manage coaches" on public.coaches;
create policy "staff manage coaches" on public.coaches for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "coach read self" on public.coaches;
create policy "coach read self" on public.coaches for select to authenticated
  using ( lower(auth_email) = lower(coalesce(auth.jwt() ->> 'email','')) );

-- coach_availability: staff all; coach manages their own
drop policy if exists "staff all avail" on public.coach_availability;
drop policy if exists "staff avail" on public.coach_availability;
create policy "staff avail" on public.coach_availability for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "coach own avail" on public.coach_availability;
create policy "coach own avail" on public.coach_availability for all to authenticated
  using ( is_coach() and coach = coach_name() ) with check ( is_coach() and coach = coach_name() );

-- coach_timeoff: staff all; coach manages their own
drop policy if exists "staff all timeoff" on public.coach_timeoff;
drop policy if exists "staff timeoff" on public.coach_timeoff;
create policy "staff timeoff" on public.coach_timeoff for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "coach own timeoff" on public.coach_timeoff;
create policy "coach own timeoff" on public.coach_timeoff for all to authenticated
  using ( is_coach() and coach = coach_name() ) with check ( is_coach() and coach = coach_name() );

-- appointments: staff all; coach sees/updates their own lessons
drop policy if exists "staff all appts" on public.appointments;
drop policy if exists "staff appts" on public.appointments;
create policy "staff appts" on public.appointments for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "coach own appts" on public.appointments;
create policy "coach own appts" on public.appointments for all to authenticated
  using ( is_coach() and coach = coach_name() ) with check ( is_coach() and coach = coach_name() );

-- session_feedback: staff all; coach may read/write feedback for their sessions
drop policy if exists "staff all feedback" on public.session_feedback;
drop policy if exists "staff feedback" on public.session_feedback;
create policy "staff feedback" on public.session_feedback for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "coach own feedback" on public.session_feedback;
create policy "coach own feedback" on public.session_feedback for all to authenticated
  using ( is_coach() and coach = coach_name() ) with check ( is_coach() and coach = coach_name() );

-- bookings: staff all; coach reads/updates rosters for classes they coach
drop policy if exists "staff all bookings" on public.bookings;
drop policy if exists "staff bookings" on public.bookings;
create policy "staff bookings" on public.bookings for all to authenticated using (is_staff()) with check (is_staff());
drop policy if exists "coach class bookings" on public.bookings;
create policy "coach class bookings" on public.bookings for all to authenticated
  using ( is_coach() and exists (
    select 1 from public.classes c
    where ('dbc' || c.id::text) = bookings.class_id
      and c.coach ilike '%' || coach_name() || '%' ) )
  with check ( is_coach() and exists (
    select 1 from public.classes c
    where ('dbc' || c.id::text) = bookings.class_id
      and c.coach ilike '%' || coach_name() || '%' ) );

-- ============================================================
-- To ROLL BACK (reopen everything to any authenticated user), run e.g.:
--   drop policy "staff only clients" on public.clients;
--   create policy "staff all clients" on public.clients for all to authenticated using (true) with check (true);
-- ...for each table. (Keep this file so you can reverse if needed.)
-- ============================================================
