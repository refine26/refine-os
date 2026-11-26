-- Read-only "viewer" role for demo access.
-- Viewers can SELECT (read) everything, but have NO write policies, so the database
-- itself rejects any insert/update/delete. This is enforced server-side — not just hidden in the UI.
-- Run this in the Supabase SQL Editor.

create table if not exists app_viewers (
  email      text primary key,
  created_at timestamptz not null default now()
);

-- Add the demo viewer.
insert into app_viewers(email) values ('jt@limitless.tech') on conflict (email) do nothing;

-- Helper: is the current logged-in user a viewer?
create or replace function is_viewer() returns boolean
  language sql stable security definer as $$
  select exists (select 1 from app_viewers where lower(email) = lower(auth.jwt() ->> 'email'));
$$;

-- Grant READ-ONLY (SELECT) access to viewers on every app table that exists.
-- No write policy is created, so writes stay denied by RLS for viewers.
do $$
declare t text;
begin
  foreach t in array array[
    'clients','bookings','appointments','passes','classes','transactions','memberships',
    'messages','web_leads','leads','announcements','session_feedback','coaches',
    'custom_forms','form_responses','waivers','points_log','rewards','attendance',
    'wl_mirror','notifications','products','staff_availability','time_off','app_admins','app_viewers'
  ]
  loop
    if exists (select 1 from information_schema.tables where table_schema='public' and table_name=t) then
      -- make sure RLS is on (so the SELECT policy is what grants viewers access)
      execute format('alter table public.%I enable row level security', t);
      execute format('drop policy if exists %I on public.%I', t||'_viewer_read', t);
      execute format('create policy %I on public.%I for select using (is_viewer())', t||'_viewer_read', t);
    end if;
  end loop;
end $$;

-- NOTE: To let JT log in, also create his auth account:
--   Supabase Dashboard -> Authentication -> Users -> Add user
--   Email: jt@limitless.tech  + a temporary password (share it with him).
-- He'll sign in at the staff app URL and land in a read-only view of the whole system.
