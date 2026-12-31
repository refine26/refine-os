-- Player date of birth on sign-up for San Diego and Kansas City.
-- DO NOT RUN from this pull request. The owner will apply it.
-- clients.dob already exists as text. This file does not add a column and does not
-- rewrite existing WellnessLiving dates such as "Jul 15, 2014".
--
-- rb_ensure_my_client keeps its current name/phone fill-in, and can also fill a
-- blank dob from the sign-up form. A blank location is filled only for San Diego.
-- Kansas City stays blank-or-KC, which the app already treats as Kansas City.
--
-- Safe to re-run.

drop function if exists public.rb_ensure_my_client(text, text, text);
drop function if exists public.rb_ensure_my_client(text, text, text, text, text);

create or replace function public.rb_ensure_my_client(
  p_first text default null,
  p_last text default null,
  p_phone text default null,
  p_dob text default null,
  p_location text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_email text := lower(trim(coalesce(auth.jwt() ->> 'email','')));
  v_id uuid;
  c public.clients;
  v_cols text;
  v_vals text;
  v_dob text := nullif(trim(coalesce(p_dob,'')), '');
  v_loc text := nullif(trim(coalesce(p_location,'')), '');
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
    end if;
    -- Fill a blank date of birth for either location. Never overwrite an existing DOB or location.
    if v_dob is not null then
      update public.clients set dob = left(v_dob, 32)
       where id = v_id and coalesce(trim(dob),'') = '';
    end if;
    if v_loc is not null and (v_loc ilike '%san diego%' or v_loc ilike '%refine sd%' or v_loc = 'SD') then
      update public.clients set location = 'San Diego - Refine SD'
       where id = v_id and coalesce(trim(location),'') = '';
    end if;
    select * into c from public.clients where id = v_id;
    return jsonb_build_object('ok',true,'created',false,'filled',true,'client',to_jsonb(c));
  end if;
  -- only the columns this database has (defaults apply to everything else)
  select string_agg(quote_ident(k), ',' order by k), string_agg(quote_nullable(v), ',' order by k) into v_cols, v_vals
    from jsonb_each_text(jsonb_build_object('email', v_email, 'client_type', 'Prospect',
           'first_name', coalesce(left(trim(p_first),80),''), 'last_name', coalesce(left(trim(p_last),80),''),
           'phone', coalesce(left(trim(p_phone),40),''),
           'dob', coalesce(left(v_dob,32),''),
           'location', case when v_loc is not null and (v_loc ilike '%san diego%' or v_loc ilike '%refine sd%' or v_loc = 'SD')
                            then 'San Diego - Refine SD' else '' end)) e(k, v)
   where exists (select 1 from information_schema.columns where table_schema='public' and table_name='clients' and column_name=e.k)
     and coalesce(v,'') <> '';
  execute format('insert into public.clients (%s) values (%s) returning *', v_cols, v_vals) into c;
  return jsonb_build_object('ok',true,'created',true,'client',to_jsonb(c));
end
$function$;

revoke all on function public.rb_ensure_my_client(text, text, text, text, text) from public;
grant execute on function public.rb_ensure_my_client(text, text, text, text, text) to authenticated, service_role;
