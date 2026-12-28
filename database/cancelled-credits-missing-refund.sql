-- READ ONLY. Lists cancelled private lessons and cancelled class bookings
-- whose credit does not have a matching refund ledger row.
-- Safe to run. Does not update passes or insert ledger rows.
--
-- How to read the result:
--   restore_credit = true  → the pass looks short; the restore script may add 1 credit
--   restore_credit = false → a refund ledger row is missing, but the pass balance is
--                            already higher than the ledger (a silent staff refund).
--                            Do not add another credit. Backfill the ledger only if wanted.
--
-- Private late-cancel from Check-in currently stores status 'Cancelled' and keeps the
-- credit on purpose. Review each row before restoring.

with appt_booking as (
  select
    a.id as appt_id,
    a.client_id,
    a.client_name,
    a.coach,
    a.date as session_date,
    a.start_time,
    a.location,
    a.status,
    a.pass_id,
    p.email as pass_email,
    p.credits_remaining,
    p.weekly,
    (
      select l.created_at
        from public.credit_ledger l
       where l.pass_id = a.pass_id::text
         and l.reason = 'booking'
         and l.delta < 0
         and l.note ilike '%' || a.date::text || '%'
       order by l.created_at
       limit 1
    ) as booked_at,
    exists (
      select 1
        from public.credit_ledger l
       where l.reason = 'refund'
         and (
           l.booking_id = a.id::text
           or (l.pass_id = a.pass_id::text and l.note ilike '%' || a.date::text || '%')
         )
    ) as has_refund_ledger,
    (
      select coalesce(sum(l.delta), 0)
        from public.credit_ledger l
       where l.pass_id = a.pass_id::text
    ) as ledger_sum
  from public.appointments a
  left join public.passes p on p.id = a.pass_id
  where a.status ~* 'cancel'
),
class_cancel as (
  select
    b.id as booking_id,
    b.client_id,
    b.client_name,
    b.class_name,
    b.class_date,
    b.status,
    b.pass_id,
    p.credits_remaining,
    p.weekly,
    exists (
      select 1 from public.credit_ledger l
       where l.reason = 'refund'
         and (l.booking_id = b.id::text or (l.pass_id = b.pass_id::text and l.class_date = b.class_date))
    ) as has_refund_ledger,
    (
      select coalesce(sum(l.delta), 0)
        from public.credit_ledger l
       where l.pass_id = b.pass_id::text
    ) as ledger_sum
  from public.bookings b
  left join public.passes p on p.id = b.pass_id
  where b.status ~* 'cancel'
)
select
  'private'::text as kind,
  appt_id::text as session_id,
  client_name,
  session_date,
  start_time,
  location,
  status,
  pass_id::text,
  credits_remaining,
  ledger_sum,
  has_refund_ledger,
  booked_at is not null as credit_was_taken,
  (
    booked_at is not null
    and not has_refund_ledger
    and pass_id is not null
    and coalesce(weekly, false) = false
    and coalesce(credits_remaining, 0) <= coalesce(ledger_sum, 0)
  ) as restore_credit,
  case
    when pass_id is null then 'No pass on the lesson — nothing to refund.'
    when coalesce(weekly, false) then 'Weekly pass — no session credit to return.'
    when booked_at is null then 'No booking ledger debit found for this date — confirm a credit was taken.'
    when has_refund_ledger then 'Refund ledger already exists.'
    when coalesce(credits_remaining, 0) > coalesce(ledger_sum, 0)
      then 'Refund ledger missing, but the pass is already above the ledger. Do not add another credit.'
    else 'Credit was taken and no refund is recorded. Candidate to restore.'
  end as note
from appt_booking
where booked_at is not null
  and not has_refund_ledger

union all

select
  'class'::text,
  booking_id::text,
  client_name,
  class_date,
  null,
  class_name,
  status,
  pass_id::text,
  credits_remaining,
  ledger_sum,
  has_refund_ledger,
  pass_id is not null,
  (
    pass_id is not null
    and not has_refund_ledger
    and coalesce(weekly, false) = false
    and coalesce(credits_remaining, 0) <= coalesce(ledger_sum, 0)
  ),
  case
    when has_refund_ledger then 'Refund ledger already exists.'
    when pass_id is null then 'No pass on the booking.'
    when coalesce(credits_remaining, 0) > coalesce(ledger_sum, 0)
      then 'Refund ledger missing, but the pass is already above the ledger. Do not add another credit.'
    else 'Cancelled class booking with no refund ledger. Candidate to restore.'
  end
from class_cancel
where not has_refund_ledger

order by session_date, client_name;
