-- WellnessLiving read-only mirror.
-- Each row is a raw copy of one WL record (client, class, staff, product), pulled via wl-proxy.
-- Run this in the Supabase SQL Editor before using the "WellnessLiving Sync" tab.

create table if not exists wl_mirror (
  kind       text        not null,              -- 'clients' | 'classes' | 'staff' | 'catalog'
  wl_id      text        not null,              -- WellnessLiving id for this record
  name       text,                              -- display name (convenience)
  data       jsonb       not null,              -- full raw WL record
  synced_at  timestamptz not null default now(),
  primary key (kind, wl_id)
);

create index if not exists wl_mirror_kind_idx on wl_mirror (kind);

alter table wl_mirror enable row level security;

-- Only owners/admins can read or write the WL mirror (uses the app's existing is_admin() helper).
drop policy if exists wl_mirror_admin_all on wl_mirror;
create policy wl_mirror_admin_all on wl_mirror
  for all
  using (is_admin())
  with check (is_admin());
