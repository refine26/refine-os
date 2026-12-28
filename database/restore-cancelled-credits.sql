-- RESTORE SCRIPT — DO NOT RUN until Kaden reviews the read-only query
-- database/cancelled-credits-missing-refund.sql and approves each row.
--
-- This script only restores a credit when ALL of these are true:
--   1. the private lesson is Cancelled
--   2. a booking ledger debit exists for that pass and session date
--   3. no refund ledger row exists for that appointment id or session date
--   4. the pass is not weekly
--   5. passes.credits_remaining <= sum(credit_ledger.delta) for that pass
--      (if the pass is already higher, a silent refund already landed)
--
-- It is idempotent: a second run finds the refund ledger row and skips.
-- It does not restore class bookings automatically. Class cancels delete the
-- booking row; review booking_log separately if a class cancel shows up.

begin;

with candidates as (
  select
    a.id as appt_id,
    a.client_id,
    a.date as session_date,
    a.pass_id,
    p.email as pass_email,
    p.credits_remaining,
    (
      select coalesce(sum(l.delta), 0)
        from public.credit_ledger l
       where l.pass_id = a.pass_id::text
    ) as ledger_sum
  from public.appointments a
  join public.passes p on p.id = a.pass_id
  where a.status ~* 'cancel'
    and coalesce(p.weekly, false) = false
    and exists (
      select 1 from public.credit_ledger l
       where l.pass_id = a.pass_id::text
         and l.reason = 'booking'
         and l.delta < 0
         and l.note ilike '%' || a.date::text || '%'
    )
    and not exists (
      select 1 from public.credit_ledger l
       where l.reason = 'refund'
         and (
           l.booking_id = a.id::text
           or (l.pass_id = a.pass_id::text and l.note ilike '%' || a.date::text || '%')
         )
    )
),
to_restore as (
  select * from candidates
   where coalesce(credits_remaining, 0) <= coalesce(ledger_sum, 0)
),
updated as (
  update public.passes p
     set credits_remaining = coalesce(p.credits_remaining, 0) + 1
    from to_restore t
   where p.id = t.pass_id
  returning p.id, p.credits_remaining, p.email, t.appt_id, t.client_id, t.session_date
)
insert into public.credit_ledger (
  pass_id, client_id, family_email, delta, balance_after, reason,
  booking_id, class_date, actor_email, note
)
select
  u.id::text,
  u.client_id,
  lower(u.email),
  1,
  u.credits_remaining,
  'refund',
  u.appt_id::text,
  u.session_date,
  'restore:cancelled-credit',
  'Restored credit for cancelled private lesson ' || u.session_date::text
from updated u;

-- Review the rows above, then COMMIT; or ROLLBACK;
-- Left open on purpose so this cannot silently commit if someone pastes it.
rollback;
