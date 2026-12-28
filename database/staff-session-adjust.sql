-- Staff Add / Remove Sessions on a client pass.
-- DO NOT RUN on production until Kaden approves.
-- Additive function only. Does not change existing credit balances.

create or replace function public.staff_pass_original_size(p public.passes)
returns integer
language plpgsql
stable
set search_path = public
as $$
declare
  v_from_name int;
  v_from_ledger int;
begin
  -- "20 Private...", "10 Pack...", "5 Technical..."
  v_from_name := nullif(substring(coalesce(p.purchase_option, '') from '([0-9]+)'), '')::int;
  if v_from_name is not null and (v_from_name < 1 or v_from_name > 500) then
    v_from_name := null;
  end if;

  select max(greatest(coalesce(l.delta, 0), coalesce(l.balance_after, 0)))
    into v_from_ledger
    from public.credit_ledger l
   where l.pass_id = p.id::text
     and l.reason in ('purchase', 'grant');

  return greatest(
    coalesce(v_from_name, 0),
    coalesce(v_from_ledger, 0),
    coalesce(p.credits_remaining, 0),
    1
  );
end;
$$;

create or replace function public.staff_adjust_pass_sessions(
  p_pass_id uuid,
  p_action text,
  p_amount integer,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.passes%rowtype;
  v_original int;
  v_remaining int;
  v_next int;
  v_delta int;
  v_actor text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_action text := lower(coalesce(p_action, ''));
begin
  if not public.clive_is_staff() then
    raise exception 'Staff only' using errcode = '42501';
  end if;

  if v_action not in ('add', 'remove') then
    return jsonb_build_object('ok', false, 'code', 'bad_action', 'message', 'Choose Add Sessions or Remove Sessions.');
  end if;
  if p_amount is null or p_amount < 0 then
    return jsonb_build_object('ok', false, 'code', 'bad_amount', 'message', 'Pick a number of sessions.');
  end if;

  select * into p from public.passes where id = p_pass_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Pass not found.');
  end if;
  if coalesce(p.weekly, false) then
    return jsonb_build_object('ok', false, 'code', 'weekly', 'message', 'Weekly passes are not adjusted here.');
  end if;

  v_remaining := coalesce(p.credits_remaining, 0);
  v_original := public.staff_pass_original_size(p);

  if v_action = 'add' then
    if p_amount > greatest(v_original - v_remaining, 0) then
      return jsonb_build_object('ok', false, 'code', 'above_pack', 'message',
        'You can add at most ' || greatest(v_original - v_remaining, 0) || ' sessions on this pack.',
        'original_size', v_original, 'credits_left', v_remaining);
    end if;
    v_next := v_remaining + p_amount;
    if v_next > v_original then
      return jsonb_build_object('ok', false, 'code', 'above_pack', 'message',
        'That would put this pack above its original ' || v_original || ' sessions.',
        'original_size', v_original, 'credits_left', v_remaining);
    end if;
    v_delta := p_amount;
  else
    if p_amount > v_remaining then
      return jsonb_build_object('ok', false, 'code', 'below_zero', 'message',
        'You can remove at most ' || v_remaining || ' sessions.', 'credits_left', v_remaining);
    end if;
    v_next := v_remaining - p_amount;
    if v_next < 0 then
      return jsonb_build_object('ok', false, 'code', 'below_zero', 'message', 'Remaining sessions cannot go below 0.');
    end if;
    v_delta := -p_amount;
  end if;

  if p_amount = 0 then
    return jsonb_build_object('ok', true, 'code', 'unchanged', 'credits_left', v_remaining,
      'original_size', v_original, 'message', 'No sessions changed.');
  end if;

  update public.passes
     set credits_remaining = v_next
   where id = p.id;

  insert into public.credit_ledger (
    pass_id, client_id, family_email, delta, balance_after, reason, actor_email, note
  ) values (
    p.id::text, p.client_id, lower(p.email), v_delta, v_next, 'adjust', v_actor,
    coalesce(nullif(btrim(p_note), ''), case when v_action = 'add' then 'Staff added sessions' else 'Staff removed sessions' end)
  );

  return jsonb_build_object(
    'ok', true,
    'code', v_action,
    'credits_left', v_next,
    'original_size', v_original,
    'message', case when v_action = 'add'
      then 'Added ' || p_amount || '. ' || v_next || ' remaining.'
      else 'Removed ' || p_amount || '. ' || v_next || ' remaining.'
    end
  );
end;
$$;

revoke all on function public.staff_pass_original_size(public.passes) from public;
revoke all on function public.staff_adjust_pass_sessions(uuid, text, integer, text) from public;
grant execute on function public.staff_adjust_pass_sessions(uuid, text, integer, text) to authenticated;
