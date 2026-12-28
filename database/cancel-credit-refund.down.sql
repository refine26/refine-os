-- Down migration for database/cancel-credit-refund.sql and database/early-cancel.sql.
-- Safe to run if Kaden wants the previous app behavior back.
-- Does NOT delete clients, bookings, appointments, passes, credits, or ledger rows.
-- Does NOT reverse the one manual credit added for a cancelled lesson.
-- Dropping agenda_schedule only removes the UI flag. Credit balances stay as they are.

drop function if exists public.staff_early_cancel_booking(text);
drop function if exists public.staff_early_cancel_appointment(uuid);
drop function if exists public.staff_cancel_booking(text);
drop function if exists public.staff_cancel_appointment(uuid);

drop index if exists public.credit_ledger_refund_booking_uidx;

alter table public.bookings drop column if exists cancel_reason;
alter table public.appointments drop column if exists cancel_reason;
alter table public.coaches drop column if exists agenda_schedule;
