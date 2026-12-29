-- Down migration for database/staff-book-private.sql
-- Drops the staff private-lesson booking function only.
-- Does not delete appointments, passes, credits, or credit ledger rows.

drop function if exists public.staff_book_private(uuid, text, date, text, text, text, text, uuid, boolean, boolean);
