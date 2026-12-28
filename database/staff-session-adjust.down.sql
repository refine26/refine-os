-- Down migration for database/staff-session-adjust.sql
-- Drops the staff session-adjust functions only.
-- Does not delete passes, credits, or credit ledger rows.

drop function if exists public.staff_adjust_pass_sessions(uuid, text, integer, text);
drop function if exists public.staff_pass_original_size(public.passes);
