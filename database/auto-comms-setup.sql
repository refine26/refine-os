-- Refine OS — automated session reminders & low-credit nudges
-- ADDITIVE ONLY. Safe to review in the SQL Editor. Do NOT run against production
-- until Kaden Lewis approves. Nothing in this file deletes or rewrites live rows.
--
-- Defaults: every send switch is OFF. Scheduled jobs read these flags and exit
-- without emailing anyone until an owner turns the master toggle on.
--
-- Location: reminder and nudge rows keep the client's location so San Diego (SD)
-- and Kansas City (KC) stay separated. Blank locations are treated as KC, matching
-- the rest of Refine OS.

-- ---------- settings (single row, id = 1) ----------
create table if not exists public.ro_auto_comms (
  id smallint primary key default 1 check (id = 1),
  master_enabled boolean not null default false,
  reminders_enabled boolean not null default false,
  low_credit_enabled boolean not null default false,
  reminder_subject text not null default 'See you tomorrow, {{first_name}}',
  reminder_body text not null default E'{{parent_greeting}},\n\nThis is a reminder that {{first_name}} is booked tomorrow.\n\nSESSION DETAILS\n- Session: {{session_name}}\n- When: {{session_when}}\n- Location: {{session_location}}\n- Coach: {{session_coach}}\n\nNeed to make a change? Open your account at https://booking.refinesoccer.com/#client',
  low_credit_subject text not null default '{{first_name}} is down to {{credits}} session{{credits_plural}}',
  low_credit_body text not null default E'{{parent_greeting}},\n\n{{first_name}} has {{credits}} session credit{{credits_plural}} left. Re-up now so training stays on the calendar.\n\n{{promo_callout}}\n\nBook or buy a pack: https://booking.refinesoccer.com/#client',
  promo_code text,
  promo_blurb text,
  updated_at timestamptz not null default now(),
  updated_by text
);

insert into public.ro_auto_comms (id)
values (1)
on conflict (id) do nothing;

-- Force defaults off even if a previous draft row existed with switches on.
-- Comment this UPDATE out if you are re-running after go-live and want to keep
-- the owner's current toggle state.
-- update public.ro_auto_comms set master_enabled = false, reminders_enabled = false, low_credit_enabled = false where id = 1;

-- ---------- send log (idempotency; never stores message bodies) ----------
create table if not exists public.ro_auto_comms_log (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('reminder', 'low_credit')),
  target_id text not null,
  client_id uuid,
  email text,
  location text,
  region text check (region in ('SD', 'KC')),
  sent_at timestamptz not null default now(),
  unique (kind, target_id)
);

create index if not exists ro_auto_comms_log_sent_at_idx
  on public.ro_auto_comms_log (sent_at desc);

-- ---------- optional staff location lock (branch staff see only their market) ----------
alter table public.app_staff add column if not exists location text;
comment on column public.app_staff.location is
  'Optional SD or KC lock for branch staff. Null = follow the header location switch. Owners in app_admins always see every location.';

-- ---------- RLS ----------
alter table public.ro_auto_comms enable row level security;
alter table public.ro_auto_comms_log enable row level security;

drop policy if exists ro_auto_comms_staff_read on public.ro_auto_comms;
create policy ro_auto_comms_staff_read on public.ro_auto_comms
  for select using (
    exists (select 1 from public.app_admins a where lower(a.email) = lower(auth.jwt() ->> 'email'))
    or exists (select 1 from public.app_staff s where lower(s.email) = lower(auth.jwt() ->> 'email'))
  );

drop policy if exists ro_auto_comms_owner_write on public.ro_auto_comms;
create policy ro_auto_comms_owner_write on public.ro_auto_comms
  for update using (
    exists (select 1 from public.app_admins a where lower(a.email) = lower(auth.jwt() ->> 'email'))
  )
  with check (
    exists (select 1 from public.app_admins a where lower(a.email) = lower(auth.jwt() ->> 'email'))
  );

drop policy if exists ro_auto_comms_log_staff_read on public.ro_auto_comms_log;
create policy ro_auto_comms_log_staff_read on public.ro_auto_comms_log
  for select using (
    exists (select 1 from public.app_admins a where lower(a.email) = lower(auth.jwt() ->> 'email'))
    or exists (select 1 from public.app_staff s where lower(s.email) = lower(auth.jwt() ->> 'email'))
  );

-- Inserts into the log are service-role only (scheduled function). No client policies.
