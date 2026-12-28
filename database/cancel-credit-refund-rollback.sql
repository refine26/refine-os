-- Rollback for database/cancel-credit-refund.sql
-- DO NOT RUN unless Kaden asks to undo the approved migration.
-- Does not remove ledger rows or change pass balances.

drop function if exists public.staff_cancel_booking(text);
drop function if exists public.staff_cancel_appointment(uuid);

drop index if exists public.credit_ledger_refund_booking_uidx;

alter table public.coaches drop column if exists agenda_schedule;
