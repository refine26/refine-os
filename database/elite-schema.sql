-- ELITE SOCCER — base schema (core tables the app needs).
-- Run this FIRST in the Elite Supabase SQL Editor, then run the feature files in /setup-sql.
-- Idempotent (IF NOT EXISTS) and RLS left OFF so the owner app works immediately;
-- run rls-hardening-setup.sql before launch to lock it down.

-- ===== Clients (the people) =====
create table if not exists clients (
  id            uuid primary key default gen_random_uuid(),
  first_name    text,
  last_name     text,
  email         text,
  phone         text,
  home_phone    text,
  work_phone    text,
  dob           date,
  gender        text,
  address       text,
  city          text,
  region        text,
  postal_code   text,
  country       text,
  location      text,
  referrer      text,
  team_name     text,
  age_group     text,
  position      text,
  shirt_size    text,
  client_type   text,                 -- 'Active Member','Active Pass Holder','Prospect', etc.
  client_since  date,
  wl_user_id    text,                 -- WellnessLiving id (optional)
  parent_id     uuid references clients(id) on delete set null,  -- family link
  relationship  text,
  account_balance numeric default 0,
  rewards_points  integer default 0,
  membership    jsonb,
  created_at    timestamptz default now()
);
create index if not exists clients_email_idx on clients (lower(email));
create index if not exists clients_parent_idx on clients (parent_id);
create index if not exists clients_type_idx on clients (client_type);

-- ===== Classes (recurring class templates) =====
create table if not exists classes (
  id           uuid primary key default gen_random_uuid(),
  name         text,
  coach        text,                  -- comma-separated names allowed
  day_of_week  integer,              -- 1=Mon .. 7=Sun
  start_time   text,                 -- 'HH:MM'
  end_time     text,
  capacity     integer default 8,
  location     text,
  created_at   timestamptz default now()
);

-- ===== Bookings (a client booked into a class occurrence) =====
create table if not exists bookings (
  id            uuid primary key default gen_random_uuid(),
  class_id      text,
  class_date    date,
  class_name    text,
  client_id     uuid references clients(id) on delete cascade,
  client_name   text,
  coach         text,
  pass_id       uuid,
  status        text default 'Booked',   -- Booked / Attended / No-show / Cancelled
  checked_in_at timestamptz,
  created_at    timestamptz default now()
);
create index if not exists bookings_client_idx on bookings (client_id);
create index if not exists bookings_date_idx on bookings (class_date);
create index if not exists bookings_class_idx on bookings (class_id, class_date);

-- ===== Passes / credits =====
create table if not exists passes (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid references clients(id) on delete cascade,
  name             text,
  email            text,
  phone            text,
  purchase_option  text,
  type             text,             -- class_pack / private / private_gk / program / clinic / camp
  credits_remaining integer default 0,
  weekly           boolean default false,
  expiration       text,
  reward           text,
  last_nudge       date,
  created_at       timestamptz default now()
);
create index if not exists passes_client_idx on passes (client_id);
create index if not exists passes_email_idx on passes (lower(email));

-- ===== Session feedback / ratings =====
create table if not exists session_feedback (
  id           uuid primary key default gen_random_uuid(),
  booking_id   uuid,
  client_id    uuid,
  client_name  text,
  coach        text,
  class_name   text,
  session_date date,
  rating       integer,
  coach_rating integer,
  notes        text,
  coach_notes  text,
  coach_done   boolean default false,
  status       text,
  date         timestamptz default now()
);

-- ===== Programs / camps & clinics =====
create table if not exists programs (
  id          uuid primary key default gen_random_uuid(),
  name        text,
  description text,
  price       numeric,
  start_date  date,
  end_date    date,
  capacity    integer,
  active      boolean default true,
  created_at  timestamptz default now()
);

-- ===== Program enrollments =====
create table if not exists enrollments (
  id           uuid primary key default gen_random_uuid(),
  program_id   uuid references programs(id) on delete cascade,
  program_name text,
  client_id    uuid references clients(id) on delete cascade,
  client_name  text,
  status       text default 'Enrolled',
  created_at   timestamptz default now()
);

-- ===== Gift cards =====
create table if not exists gift_cards (
  id              uuid primary key default gen_random_uuid(),
  code            text unique,
  amount          numeric,
  balance         numeric,
  purchaser       text,
  recipient_name  text,
  recipient_email text,
  message         text,
  status          text default 'Active',
  created_at      timestamptz default now()
);

-- ===== Saved payment methods (masked only — never store full card numbers) =====
create table if not exists payment_methods (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid references clients(id) on delete cascade,
  brand        text,
  last4        text,
  name_on_card text,
  address      text,
  is_default   boolean default false,
  created_at   timestamptz default now()
);

-- ===== Announcements (shown on client home) =====
create table if not exists announcements (
  id         uuid primary key default gen_random_uuid(),
  title      text,
  body       text,
  active     boolean default true,
  created_at timestamptz default now()
);

-- ===== App state (shared snapshot used by the app's cloud sync) =====
create table if not exists app_state (
  id         text primary key default 'main',
  data       jsonb,
  updated_at timestamptz default now()
);

-- ===== WellnessLiving mirror (optional; only if Elite ever uses WL) =====
create table if not exists wl_mirror (
  kind      text not null,
  wl_id     text not null,
  name      text,
  data      jsonb not null,
  synced_at timestamptz not null default now(),
  primary key (kind, wl_id)
);

-- Done. Next: run the files in /setup-sql for the remaining feature tables
-- (appointments, memberships, transactions, coaches, messages, products, etc.),
-- then rls-hardening-setup.sql before you launch.
