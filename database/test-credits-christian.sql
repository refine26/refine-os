-- Test credits for christian@refinetmc.com
-- Run once in Supabase → SQL Editor. Safe to re-run (it won't duplicate the client row).

-- 1) Make sure Christian has a client record (needed so bookings attach to an account).
insert into public.clients (first_name, last_name, email, phone, client_type, location)
select 'Christian', 'Duke', 'christian@refinetmc.com', '', 'Client', 'Lenexa - Refine KC'
where not exists (
  select 1 from public.clients where lower(email) = lower('christian@refinetmc.com')
);

-- 2) Add test credits: group classes, private lessons, and goalkeeper sessions.
insert into public.passes (name, email, phone, purchase_option, type, credits_remaining, weekly, expiration)
values
  ('Christian Duke', 'christian@refinetmc.com', '', 'TEST - 10 Class Pack',        'class_pack', 10, false, 'Never expires'),
  ('Christian Duke', 'christian@refinetmc.com', '', 'TEST - 5 Private Lessons',     'private',     5, false, 'Never expires'),
  ('Christian Duke', 'christian@refinetmc.com', '', 'TEST - 2 Goalkeeper Sessions', 'private_gk',  2, false, 'Never expires');
