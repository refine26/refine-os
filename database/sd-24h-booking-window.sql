-- San Diego 6-hour client booking window.
-- DO NOT RUN on production until Kaden approves.
-- Kansas City is unchanged. Staff and admin bookings are not blocked.
-- Function and trigger names keep the historical sd_24h / sd_within_24h labels.
--
-- Why triggers instead of rewriting rb_book_core / create_portal_order:
-- those functions are large and live only in the database. Triggers add the
-- rule without replacing them.
--
-- Paid private lessons are fulfilled later by the Airwallex webhook using the
-- service role. The appointment trigger skips the service role so a payment
-- that already started is not stranded. The portal_orders trigger blocks a
-- client from starting that payment inside the 6-hour window.

create or replace function public.sd_24h_window_message()
returns text
language sql
immutable
as $$
  select 'This is within our 6-hour booking period. If you would like to book into this session, please text or call (785) 260-4474.';
$$;

create or replace function public.sd_within_24h(p_start timestamptz)
returns boolean
language sql
stable
as $$
  select p_start is not null and p_start < now() + interval '6 hours';
$$;

create or replace function public.sd_24h_bypass()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.clive_is_staff() then
    return true;
  end if;
  -- Webhook fulfillment and other trusted server jobs. Clients never hold this role.
  if coalesce(auth.role(), '') = 'service_role' then
    return true;
  end if;
  return false;
end;
$$;

create or replace function public.sd_class_active_booked(p_class_id text, p_date date)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int
    from public.bookings b
   where b.class_id = p_class_id
     and b.class_date = p_date
     and not public.rb_is_cancel_status(b.status);
$$;

create or replace function public.sd_24h_guard_booking()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.classes;
  v_start timestamptz;
begin
  if public.sd_24h_bypass() then
    return new;
  end if;
  if public.rb_is_cancel_status(new.status) then
    return new;
  end if;

  select * into c from public.classes where 'dbc' || id::text = new.class_id;
  if not found or public.rb_region(c.location) <> 'SD' then
    return new;
  end if;

  v_start := public.rb_session_start(new.class_date, c.start_time::text, c.location);
  if not public.sd_within_24h(v_start) then
    return new;
  end if;

  -- A coach is already scheduled once anyone is booked.
  if public.sd_class_active_booked(new.class_id, new.class_date) > 0 then
    return new;
  end if;

  raise exception '%', public.sd_24h_window_message() using errcode = 'P0001';
end;
$$;

create or replace function public.sd_24h_guard_appointment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_start timestamptz;
begin
  if public.sd_24h_bypass() then
    return new;
  end if;
  if coalesce(new.status, '') ~* 'cancel' then
    return new;
  end if;
  if public.rb_region(new.location) <> 'SD' then
    return new;
  end if;
  v_start := public.rb_session_start(new.date, new.start_time, new.location);
  if public.sd_within_24h(v_start) then
    raise exception '%', public.sd_24h_window_message() using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create or replace function public.sd_24h_guard_lesson_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  w jsonb;
  v_start timestamptz;
begin
  if public.sd_24h_bypass() then
    return new;
  end if;
  if public.rb_region(new.location) <> 'SD' then
    return new;
  end if;
  for w in select value from jsonb_array_elements(coalesce(new.windows, '[]'::jsonb))
  loop
    v_start := public.rb_session_start((w ->> 'date')::date, coalesce(w ->> 'from', '00:00'), new.location);
    if public.sd_within_24h(v_start) then
      raise exception '%', public.sd_24h_window_message() using errcode = 'P0001';
    end if;
  end loop;
  return new;
end;
$$;

create or replace function public.sd_24h_guard_portal_order()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_loc text;
  v_start timestamptz;
begin
  if public.sd_24h_bypass() then
    return new;
  end if;
  if new.kind is distinct from 'private_booking' then
    return new;
  end if;
  v_loc := new.payload ->> 'location';
  if public.rb_region(v_loc) <> 'SD' then
    return new;
  end if;
  v_start := public.rb_session_start((new.payload ->> 'date')::date, coalesce(new.payload ->> 'start', '00:00'), v_loc);
  if public.sd_within_24h(v_start) then
    raise exception '%', public.sd_24h_window_message() using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.sd_class_active_booked(text, date) from public;
grant execute on function public.sd_class_active_booked(text, date) to authenticated, anon, service_role;

drop trigger if exists sd_24h_guard_booking on public.bookings;
create trigger sd_24h_guard_booking
  before insert on public.bookings
  for each row execute function public.sd_24h_guard_booking();

drop trigger if exists sd_24h_guard_appointment on public.appointments;
create trigger sd_24h_guard_appointment
  before insert on public.appointments
  for each row execute function public.sd_24h_guard_appointment();

drop trigger if exists sd_24h_guard_lesson_request on public.rb_lesson_requests;
create trigger sd_24h_guard_lesson_request
  before insert on public.rb_lesson_requests
  for each row execute function public.sd_24h_guard_lesson_request();

drop trigger if exists sd_24h_guard_portal_order on public.portal_orders;
create trigger sd_24h_guard_portal_order
  before insert on public.portal_orders
  for each row execute function public.sd_24h_guard_portal_order();
