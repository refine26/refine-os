-- Refine OS — staff cancel returns the credit (review only).
-- DO NOT RUN on production until Kaden approves.
-- Additive: new function, unique refund index, coaches.agenda_schedule flag.
-- Safe to re-run. Does not change existing rows except turning the schedule
-- flag on for the coach record whose login email is kaden@refinesoccer.com.

-- One refund ledger row per booking/appointment id.
create unique index if not exists credit_ledger_refund_booking_uidx
  on public.credit_ledger (booking_id)
  where reason = 'refund' and booking_id is not null and booking_id <> '';

-- Per-coach UI flag. Default off, so every other coach and staff schedule stays unchanged.
alter table public.coaches
  add column if not exists agenda_schedule boolean not null default false;

comment on column public.coaches.agenda_schedule is
  'When true, this login gets the simplified Day/Week/Month schedule. Default false.';

-- Turn the flag on for Kaden Lewis only, matched by his coach login email (not by name).
update public.coaches
   set agenda_schedule = true
 where lower(coalesce(auth_email, email, '')) = 'kaden@refinesoccer.com';

-- Staff cancel of a private lesson. Always allowed after the session date.
-- Refunds the credit once, writes a ledger row, and does nothing on a second press.
create or replace function public.staff_cancel_appointment(p_appt_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.appointments%rowtype;
  p public.passes%rowtype;
  v_bal int;
  v_refunded boolean := false;
  v_actor text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_already boolean := false;
begin
  if not public.clive_is_staff() then
    raise exception 'Staff only' using errcode = '42501';
  end if;

  select * into a from public.appointments where id = p_appt_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Lesson not found.');
  end if;

  if coalesce(a.status, '') ~* 'cancel' then
    return jsonb_build_object(
      'ok', true,
      'code', 'already_cancelled',
      'refunded', false,
      'message', 'This lesson is already cancelled. The credit was not changed again.'
    );
  end if;

  -- Staff cancel means the session is not happening, including after the date.
  -- Late-cancel (credit kept) stays a separate check-in action.
  update public.appointments
     set status = 'Cancelled'
   where id = a.id;

  if a.pass_id is not null then
    select * into p from public.passes where id = a.pass_id for update;
    if found and not coalesce(p.weekly, false) then
      select exists (
        select 1 from public.credit_ledger
         where reason = 'refund'
           and booking_id = a.id::text
      ) into v_already;

      if not v_already then
        update public.passes
           set credits_remaining = coalesce(credits_remaining, 0) + 1
         where id = p.id
        returning credits_remaining into v_bal;

        insert into public.credit_ledger (
          pass_id, client_id, family_email, delta, balance_after, reason,
          booking_id, class_date, actor_email, note
        ) values (
          p.id::text, a.client_id, lower(p.email), 1, v_bal, 'refund',
          a.id::text, a.date, v_actor,
          'Private lesson cancelled ' || a.date::text || ' — credit returned'
        );
        v_refunded := true;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'code', 'cancelled',
    'refunded', v_refunded,
    'credits_left', v_bal,
    'message', case
      when v_refunded then 'Cancelled — 1 credit returned.'
      when a.pass_id is null then 'Cancelled. No credit was attached to this lesson.'
      else 'Cancelled.'
    end
  );
end;
$$;

revoke all on function public.staff_cancel_appointment(uuid) from public;
grant execute on function public.staff_cancel_appointment(uuid) to authenticated;

-- Class cancel already goes through cancel_booking(..., waive_late := true) for staff,
-- which refunds even after the session start and writes the ledger. No change required
-- for that path. This wrapper exists so staff class cancel stays one call and always
-- waives the late window (staff cancel = session not delivered).
create or replace function public.staff_cancel_booking(p_booking_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.clive_is_staff() then
    raise exception 'Staff only' using errcode = '42501';
  end if;
  return public.cancel_booking(p_booking_id, true);
end;
$$;

revoke all on function public.staff_cancel_booking(text) from public;
grant execute on function public.staff_cancel_booking(text) to authenticated;
