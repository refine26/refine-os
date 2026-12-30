-- Early Cancel for staff. Review, then run after cancel-credit-refund.sql.
-- Additive. Refunds once, records reason early_cancel, writes a ledger row.
-- Works for today and past sessions in Kansas City and San Diego.

alter table public.appointments add column if not exists cancel_reason text;
alter table public.bookings add column if not exists cancel_reason text;

create or replace function public.staff_early_cancel_appointment(p_appt_id uuid)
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
begin
  if not public.clive_is_staff() then
    raise exception 'Staff only' using errcode = '42501';
  end if;

  select * into a from public.appointments where id = p_appt_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Lesson not found.');
  end if;

  if coalesce(a.status, '') ~* 'cancel' or coalesce(a.cancel_reason, '') = 'early_cancel' then
    return jsonb_build_object('ok', true, 'code', 'already_cancelled', 'refunded', false,
      'message', 'Already cancelled. The credit was not changed again.');
  end if;

  update public.appointments
     set status = 'Cancelled', cancel_reason = 'early_cancel'
   where id = a.id;

  if a.pass_id is not null then
    select * into p from public.passes where id = a.pass_id for update;
    if found and not coalesce(p.weekly, false)
       and not exists (
         select 1 from public.credit_ledger
          where reason = 'refund' and booking_id = a.id::text
       ) then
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
        'Early cancel — private lesson ' || a.date::text || ' — credit returned'
      );
      v_refunded := true;
    end if;
  end if;

  return jsonb_build_object('ok', true, 'code', 'early_cancel', 'refunded', v_refunded,
    'credits_left', v_bal,
    'message', case when v_refunded then 'Early cancel — 1 credit returned.' else 'Early cancel recorded.' end);
end;
$$;

revoke all on function public.staff_early_cancel_appointment(uuid) from public;
grant execute on function public.staff_early_cancel_appointment(uuid) to authenticated;

create or replace function public.staff_early_cancel_booking(p_booking_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bookings%rowtype;
  p public.passes%rowtype;
  v_bal int;
  v_refunded boolean := false;
  v_actor text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if not public.clive_is_staff() then
    raise exception 'Staff only' using errcode = '42501';
  end if;

  select * into b from public.bookings where id::text = p_booking_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Booking not found.');
  end if;

  if public.rb_is_cancel_status(b.status) or coalesce(b.cancel_reason, '') = 'early_cancel' then
    return jsonb_build_object('ok', true, 'code', 'already_cancelled', 'refunded', false,
      'message', 'Already cancelled. The credit was not changed again.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('rb:' || b.class_id || '|' || b.class_date::text, 0));

  -- Status Cancelled keeps the existing unique indexes free for a later rebooking.
  update public.bookings
     set status = 'Cancelled', cancel_reason = 'early_cancel'
   where id = b.id;

  if b.pass_id is not null then
    select * into p from public.passes where id = b.pass_id for update;
    if found and not coalesce(p.weekly, false)
       and not exists (
         select 1 from public.credit_ledger
          where reason = 'refund' and booking_id = b.id::text
       ) then
      update public.passes
         set credits_remaining = coalesce(credits_remaining, 0) + 1
       where id = p.id
      returning credits_remaining into v_bal;
      insert into public.credit_ledger (
        pass_id, client_id, family_email, delta, balance_after, reason,
        booking_id, class_id, class_date, actor_email, note
      ) values (
        p.id::text, b.client_id, lower(p.email), 1, v_bal, 'refund',
        b.id::text, b.class_id, b.class_date, v_actor,
        'Early cancel — ' || coalesce(b.class_name, 'class') || ' — credit returned'
      );
      v_refunded := true;
    end if;
  end if;

  insert into public.booking_log (
    booking_id, client_id, client_name, class_id, class_date, class_name,
    action, pass_id, credit_delta, actor_email, detail
  ) values (
    b.id::text, b.client_id, b.client_name, b.class_id, b.class_date, b.class_name,
    'early_cancel', b.pass_id::text, case when v_refunded then 1 else 0 end, v_actor,
    jsonb_build_object('reason', 'early_cancel', 'booking', to_jsonb(b))
  );

  perform public.rb_fill_spots(b.class_id, b.class_date);

  return jsonb_build_object('ok', true, 'code', 'early_cancel', 'refunded', v_refunded,
    'credits_left', v_bal,
    'message', case when v_refunded then 'Early cancel — 1 credit returned.' else 'Early cancel recorded.' end);
end;
$$;

revoke all on function public.staff_early_cancel_booking(text) from public;
grant execute on function public.staff_early_cancel_booking(text) to authenticated;
