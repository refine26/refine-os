-- Staff private-lesson booking from the Schedule, with an availability override.
-- DO NOT RUN on production until approved.
-- Additive function only. Does not change client booking RPCs, client availability
-- rules, existing appointments, or credit balances.
--
-- staff_book_private is staff-only (clive_is_staff). Clients keep using
-- clive_book_private / rb_private_slot_check, which still require a matching
-- coach_availability slot.
--
-- When p_override_availability is false, staff follow the same availability grid
-- as clients (window, slot length, and start alignment). When it is true, staff
-- may book a coach with no listed hours, or a time that does not sit on that
-- grid (for example 6:15 AM inside a 6:00–10:00 AM window).
-- Overlapping non-cancelled appointments for the same coach stay blocked.
-- A matching client pass still decrements passes.credits_remaining and writes
-- a credit_ledger row with reason 'booking'.

create or replace function public.staff_book_private(
  p_player uuid,
  p_coach text,
  p_date date,
  p_start text,
  p_end text,
  p_type text,
  p_location text,
  p_pass uuid default null,
  p_override_availability boolean default false,
  p_unpaid boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_type text := coalesce(nullif(btrim(p_type), ''), 'private');
  v_coach text := btrim(coalesce(p_coach, ''));
  v_loc text := nullif(btrim(coalesce(p_location, '')), '');
  s int := public.rb_hm(p_start);
  e int := public.rb_hm(p_end);
  v_start text;
  v_end text;
  v_aligned boolean := false;
  v_off boolean := false;
  v_id uuid;
  p public.passes;
  pl public.clients;
  v_bal int;
begin
  if not public.clive_is_staff() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Staff only.');
  end if;

  if p_player is null then
    return jsonb_build_object('ok', false, 'code', 'no_player', 'message', 'Choose a client.');
  end if;
  if v_coach = '' then
    return jsonb_build_object('ok', false, 'code', 'no_coach', 'message', 'Choose a coach.');
  end if;
  if p_date is null or s is null or e is null or e <= s then
    return jsonb_build_object('ok', false, 'code', 'bad_time', 'message', 'Enter a start time and an end time after it.');
  end if;
  if v_type not in ('private', 'private_gk') then
    return jsonb_build_object('ok', false, 'code', 'bad_type', 'message', 'Pick Private or Goalkeeper.');
  end if;
  if v_loc is null then
    return jsonb_build_object('ok', false, 'code', 'no_location', 'message', 'Choose a location.');
  end if;

  select * into pl from public.clients where id = p_player;
  if pl.id is null then
    return jsonb_build_object('ok', false, 'code', 'no_player', 'message', 'That client was not found.');
  end if;

  v_start := public.rb_mh(s);
  v_end := public.rb_mh(e);

  perform pg_advisory_xact_lock(hashtextextended('rb:pv|' || v_coach || '|' || p_date::text, 0));

  -- Accidental double-booking stays blocked, including when availability is overridden.
  if exists (
    select 1 from public.appointments x
     where x.coach = v_coach
       and x.date = p_date
       and coalesce(x.status, '') !~* 'cancel'
       and public.rb_hm(x.start_time) < e
       and coalesce(public.rb_hm(x.end_time), public.rb_hm(x.start_time) + 60) > s
  ) then
    return jsonb_build_object(
      'ok', false,
      'code', 'taken',
      'message', 'That coach already has a lesson that overlaps this time. Pick another time or cancel the other lesson first.'
    );
  end if;

  if exists (
    select 1 from public.portal_orders o
     where o.kind = 'private_booking'
       and o.status = 'pending'
       and o.created_at > now() - interval '30 minutes'
       and o.payload->>'coach' = v_coach
       and (o.payload->>'date')::date = p_date
       and public.rb_hm(o.payload->>'start') < e
       and public.rb_hm(o.payload->>'end') > s
  ) then
    return jsonb_build_object(
      'ok', false,
      'code', 'held',
      'message', 'A family is checking out for that coach and time right now. Wait a few minutes or pick another time.'
    );
  end if;

  select exists (
    select 1 from public.coach_availability a
     where a.coach = v_coach
       and a.day_of_week = extract(dow from p_date)::int
       and coalesce(a.lesson_type, 'private') = v_type
       and a.location is not distinct from v_loc
       and (a.start_date is null or p_date >= a.start_date)
       and (a.end_date is null or p_date <= a.end_date)
       and public.rb_hm(a.start_time) <= s
       and e <= public.rb_hm(a.end_time)
       and e - s = coalesce(nullif(a.slot_min, 0), 60)
       and (s - public.rb_hm(a.start_time)) % coalesce(nullif(a.slot_min, 0), 60) = 0
  ) into v_aligned;

  select exists (
    select 1 from public.coach_timeoff t where t.coach = v_coach and t.date = p_date
  ) into v_off;

  if (not v_aligned or v_off) and not coalesce(p_override_availability, false) then
    return jsonb_build_object(
      'ok', false,
      'code', case when v_off then 'time_off' else 'not_available' end,
      'needs_override', true,
      'message', case
        when v_off then 'This coach is marked off that day. Check override to book anyway.'
        else 'This time is outside the coach''s listed availability, or it does not line up with the availability grid. Check override to book anyway.'
      end
    );
  end if;

  if coalesce(p_unpaid, false) then
    p := null;
  elsif p_pass is not null then
    select * into p from public.passes where id = p_pass for update;
    if p.id is null then
      return jsonb_build_object('ok', false, 'code', 'bad_pass', 'message', 'That pass was not found.');
    end if;
    if not (
      p.client_id = p_player
      or (p.client_id is null and lower(coalesce(p.email, '')) in (select public.rb_family_emails_of(p_player)))
      or (pl.email is not null and lower(coalesce(p.email, '')) = lower(pl.email))
    ) then
      return jsonb_build_object('ok', false, 'code', 'wrong_credit', 'message', 'That pass is not on this client''s account.');
    end if;
    if coalesce(p.weekly, false) then
      return jsonb_build_object('ok', false, 'code', 'wrong_credit', 'message', 'Weekly memberships are not used for private lessons.');
    end if;
    if coalesce(p.credits_remaining, 0) < 1 then
      return jsonb_build_object('ok', false, 'code', 'no_credit', 'message', 'That pass has no credits left.');
    end if;
    if p.type is not null and p.type <> all (case when v_type = 'private_gk' then array['private_gk', 'private'] else array['private'] end) then
      return jsonb_build_object('ok', false, 'code', 'wrong_credit', 'message', 'That pass cannot be used for this lesson type.');
    end if;
    if coalesce(p.group_size, 1) <> 1 then
      return jsonb_build_object('ok', false, 'code', 'wrong_credit', 'message', 'That credit is for group lessons, not a 1-on-1 lesson.');
    end if;
  else
    select * into p from public.passes x
     where (x.client_id = p_player or (x.client_id is null and lower(x.email) in (select public.rb_family_emails_of(p_player))))
       and x.type = any (case when v_type = 'private_gk' then array['private_gk', 'private'] else array['private'] end)
       and coalesce(x.credits_remaining, 0) > 0
       and not coalesce(x.weekly, false)
       and coalesce(x.group_size, 1) = 1
       and (public.rb_eff_exp(x) is null or public.rb_eff_exp(x) >= p_date)
     order by (x.type = v_type) desc, public.rb_eff_exp(x) nulls last, (x.client_id is not null) desc
     limit 1
     for update;
  end if;

  if p.id is not null then
    update public.passes
       set credits_remaining = credits_remaining - 1
     where id = p.id
    returning credits_remaining into v_bal;
  end if;

  insert into public.appointments (
    client_id, client_name, coach, date, start_time, end_time, lesson_type, location, pass_id, status, group_size
  ) values (
    p_player,
    btrim(coalesce(pl.first_name, '') || ' ' || coalesce(pl.last_name, '')),
    v_coach, p_date, v_start, v_end, v_type, v_loc,
    case when p.id is not null then p.id else null end,
    'Booked', null
  ) returning id into v_id;

  if p.id is not null then
    insert into public.credit_ledger (
      pass_id, client_id, family_email, delta, balance_after, reason,
      booking_id, class_date, actor_email, note
    ) values (
      p.id::text, p_player, lower(p.email), -1, v_bal, 'booking',
      v_id::text, p_date, v_actor,
      'Private lesson ' || p_date::text || ' ' || v_start || ' with ' || v_coach
        || case when coalesce(p_override_availability, false) then ' (staff availability override)' else '' end
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'code', 'booked',
    'appointment_id', v_id,
    'pass_id', p.id,
    'credits_left', v_bal,
    'unpaid', p.id is null,
    'override', coalesce(p_override_availability, false) and (not v_aligned or v_off),
    'message', case
      when p.id is null then 'Booked unpaid.'
      else 'Booked — 1 credit used.'
    end
  );
end;
$$;

revoke all on function public.staff_book_private(uuid, text, date, text, text, text, text, uuid, boolean, boolean) from public;
grant execute on function public.staff_book_private(uuid, text, date, text, text, text, text, uuid, boolean, boolean) to authenticated;

comment on function public.staff_book_private(uuid, text, date, text, text, text, text, uuid, boolean, boolean) is
  'Staff-only private lesson booking. p_override_availability lets staff book outside coach_availability. Clients cannot use this function.';
