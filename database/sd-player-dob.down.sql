-- Down migration for database/sd-player-dob.sql
-- Restores rb_ensure_my_client(p_first, p_last, p_phone) to the pre-change definition.
-- Restores clive_guard_client_row without the parent contact columns.
-- Drops the nullable parent contact columns added by the up migration.
-- Does not drop clients.dob and does not rewrite stored dates of birth or names.

drop function if exists public.rb_ensure_my_client(text, text, text, text, text);
drop function if exists public.rb_ensure_my_client(text, text, text);

create or replace function public.rb_ensure_my_client(
  p_first text default null,
  p_last text default null,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_email text := lower(trim(coalesce(auth.jwt() ->> 'email',''))); v_id uuid; c public.clients; v_cols text; v_vals text;
begin
  if v_email = '' then return jsonb_build_object('ok',false,'code','auth','message','Please sign in.'); end if;
  -- SD email check (rb_sd_email_verify): a San Diego family's record is returned only after this login proved the email.
  if public.rb_sd_needs_verify() then
    return jsonb_build_object('ok',false,'code','verify_email','message','Please confirm your email to open your family account.','email_masked',public.rb_sd_mask_email(v_email));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('rb:client|' || v_email, 0));
  v_id := public.rb_family_root(public.rb_family_holder(v_email));
  if v_id is not null then
    select * into c from public.clients where id = v_id;
    -- the auth sign-up trigger (handle_new_user) leaves a blank-name Prospect; fill in the names the
    -- sign-up form collected instead of inserting a second (duplicate) row. Never overwrites a name.
    if c.client_type = 'Prospect' and coalesce(trim(c.first_name),'') = '' and coalesce(trim(p_first),'') <> '' then
      update public.clients set first_name = left(trim(p_first),80),
             last_name = case when coalesce(trim(last_name),'') = '' then left(trim(coalesce(p_last,'')),80) else last_name end
       where id = v_id;
      if to_jsonb(c) ? 'phone' and coalesce(trim(p_phone),'') <> '' then
        execute 'update public.clients set phone = $1 where id = $2 and coalesce(trim(phone),'''') = '''''
          using left(trim(p_phone),40), v_id;
      end if;
      select * into c from public.clients where id = v_id;
      return jsonb_build_object('ok',true,'created',false,'filled',true,'client',to_jsonb(c));
    end if;
    return jsonb_build_object('ok',true,'created',false,'client',to_jsonb(c));
  end if;
  -- only the columns this database has (defaults apply to everything else)
  select string_agg(quote_ident(k), ',' order by k), string_agg(quote_nullable(v), ',' order by k) into v_cols, v_vals
    from jsonb_each_text(jsonb_build_object('email', v_email, 'client_type', 'Prospect',
           'first_name', coalesce(left(trim(p_first),80),''), 'last_name', coalesce(left(trim(p_last),80),''),
           'phone', coalesce(left(trim(p_phone),40),''))) e(k, v)
   where exists (select 1 from information_schema.columns where table_schema='public' and table_name='clients' and column_name=e.k);
  execute format('insert into public.clients (%s) values (%s) returning *', v_cols, v_vals) into c;
  return jsonb_build_object('ok',true,'created',true,'client',to_jsonb(c));
end
$function$;

revoke all on function public.rb_ensure_my_client(text, text, text) from public;
grant execute on function public.rb_ensure_my_client(text, text, text) to authenticated, service_role;

create or replace function public.clive_guard_client_row()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
declare
  editable text[] := array['first_name','last_name','phone','home_phone','work_phone','dob','gender',
                           'address','city','region','postal_code','country','location','referrer',
                           'team_name','shirt_size','age_group','position','relationship','updated_at',
                           'avatar_path'];
  changed text[];
  v_email text := lower(coalesce(auth.jwt() ->> 'email',''));
begin
  if current_user = 'anon' or not public.rb_is_client_session() then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    select array_agg(k order by k) into changed
      from jsonb_each(to_jsonb(new)) n(k, v)
     where not (k = any(editable)) and k not like 'play\_up\_%'
       and v is distinct from (to_jsonb(old) -> k);
    if changed is not null then
      raise exception 'Only the front desk can change: %', array_to_string(changed, ', ')
        using errcode = '42501';
    end if;
    return new;
  end if;
  if coalesce(btrim(new.email), '') <> '' and lower(btrim(new.email)) <> v_email then
    raise exception 'New accounts must use your login email' using errcode = '42501';
  end if;
  new := jsonb_populate_record(new, jsonb_build_object(
           'rewards_points', 0, 'account_balance', 0, 'wl_user_id', null, 'membership', null,
           'client_since', null, 'notes', null, 'belt', null,
           'card_brand', null, 'card_last4', null, 'card_exp', null,
           'preferred_coach', null, 'airwallex_customer_id', null,
           'client_type', case when new.client_type in ('Prospect','Family Member') then new.client_type
                               when new.parent_id is not null then 'Family Member' else 'Prospect' end,
           'paid_by', case when new.paid_by is not null
                             and new.paid_by in (select public.current_client_ids()) then new.paid_by end));
  return new;
end
$function$;

alter table public.clients drop column if exists parent_phone;
alter table public.clients drop column if exists parent_last_name;
alter table public.clients drop column if exists parent_first_name;
