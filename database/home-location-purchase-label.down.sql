-- Down migration for database/home-location-purchase-label.sql
-- Restores staff-alert, receipt, and sign-up functions to the pre-change definitions.
-- Does not clear home locations that the up migration filled in.
-- Does not rewrite bookings, orders, or credits.

drop function if exists public.rb_location_label(text);

create or replace function public.rb_sa_facility(p_client uuid, p_region text, p_explicit text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v text;
begin
  if nullif(btrim(coalesce(p_explicit, '')), '') is not null then return btrim(p_explicit); end if;
  select nullif(btrim(c.location), '') into v from public.clients c where c.id = p_client;
  if v is not null and (p_region is null or public.rb_region(v) = p_region) then return v; end if;
  return case p_region when 'SD' then 'San Diego - Refine SD' when 'KC' then 'Kansas City - Refine KC' else 'Not recorded' end;
end $function$;

create or replace function public.rb_sa_on_booking()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.classes; p public.passes; v_by_staff boolean; v_region text; v_when text; v_pay text; v_rows jsonb; v_content jsonb; v_name text;
begin
  begin
    if public.rb_is_cancel_status(new.status) then return null; end if;
    v_by_staff := coalesce(new.source, '') = 'staff';
    if coalesce(new.source, '') not in ('client', 'staff') then return null; end if;
    if not public.rb_sa_enabled(case when v_by_staff then 'staff_booking' else 'booking' end) then return null; end if;
    if v_by_staff and not public.rb_sa_enabled('booking') then return null; end if;
    select * into c from public.classes where id::text = new.class_id;
    if new.pass_id is not null then select * into p from public.passes where id::text = new.pass_id::text; end if;
    v_region := coalesce(public.rb_region(coalesce(c.location, (select cl.location from public.clients cl where cl.id = new.client_id))), 'KC');
    v_name := coalesce(nullif(btrim(new.class_name), ''), nullif(btrim(c.name), ''), 'Class');
    v_when := to_char(new.class_date, 'FMDy FMMon FMDD') || coalesce(', ' || public.rb_cr_time12(c.start_time) || ' ' || public.rb_cr_tz_label(coalesce(c.location, '')), '');
    v_pay := case when p.id is null then 'No pass recorded'
                  when coalesce(p.weekly, false) then 'No new charge — membership (' || coalesce(p.purchase_option, 'membership') || ')'
                  else 'No new charge — 1 class credit from ' || coalesce(p.purchase_option, 'a pack') || ' (' || coalesce(p.credits_remaining, 0) || ' left)' end;
    v_rows := jsonb_build_array(
      jsonb_build_array('Client', public.rb_sa_client_name(new.client_id)),
      jsonb_build_array('*Booked', v_name),
      jsonb_build_array('Session', v_when),
      jsonb_build_array('Coach', nullif(btrim(coalesce(c.coach, '')), '')),
      jsonb_build_array('Facility', public.rb_sa_facility(new.client_id, v_region, c.location)),
      jsonb_build_array('Payment', v_pay),
      jsonb_build_array('Booked on', public.rb_sa_stamp(coalesce(new.created_at, now()), v_region)),
      jsonb_build_array('Booked by', case when v_by_staff then 'Staff (on the client''s behalf)' else 'Client / family' end));
    v_content := public.rb_sa_render('A client booked a class.', null, v_rows);
    perform public.rb_sa_queue('sa:booking:bookings:' || new.id::text, new.client_id, v_region,
      'Booking: ' || public.rb_sa_short_name(new.client_id) || ' · ' || public.rb_sa_clean(v_name, 60) || ' · ' || to_char(new.class_date, 'FMMon FMDD'), v_content);
  exception when others then
    raise warning 'rb_sa_on_booking: alert skipped (booking %): %', new.id, sqlerrm;
  end;
  return null;
end $function$;

create or replace function public.rb_sa_on_pack_order_paid()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare pr public.products; v_paid numeric; v_sur numeric; v_region text; v_fac text; v_item text; v_rows jsonb; v_c jsonb; v_amt text;
begin
  begin
    if new.status is distinct from 'paid' then return null; end if;
    if new.offer_id is not null then return null; end if;
    if not public.rb_sa_enabled('purchase') then return null; end if;
    select * into pr from public.products where id = new.product_id;
    v_sur  := round(greatest(coalesce(new.surcharge_amount, 0), 0), 2);
    v_paid := round(coalesce(new.amount, 0), 2) + v_sur;
    v_region := coalesce(public.rb_region(pr.location), 'KC');
    v_fac  := public.rb_sa_facility(new.client_id, case when pr.id is null then null else v_region end);
    v_item := coalesce(nullif(btrim(pr.name), ''), 'Package');
    v_amt  := public.rb_cr_money(v_paid) || case when v_sur > 0 then ' (price ' || public.rb_cr_money(new.amount) || ' + card fee ' || public.rb_cr_money(v_sur) || ')' else '' end;
    v_rows := jsonb_build_array(
      jsonb_build_array('Client', public.rb_sa_client_name(new.client_id)),
      jsonb_build_array('Item', v_item || case when coalesce(pr.recurring, false) then ' (membership)' else '' end),
      jsonb_build_array('*Amount paid', v_amt),
      jsonb_build_array('Discount', case when coalesce(new.discount_amount, 0) > 0 then '−' || public.rb_cr_money(new.discount_amount) || coalesce(' (code ' || nullif(btrim(new.discount_code), '') || ')', '') else null end),
      jsonb_build_array('Facility', v_fac),
      jsonb_build_array('When', public.rb_sa_stamp(coalesce(new.paid_at, now()), v_region)),
      jsonb_build_array('Placed by', case when public.rb_sa_is_staff_email(new.created_by_email) then 'Staff (on the client''s behalf)' else null end),
      jsonb_build_array('Order', upper(left(new.id::text, 8))));
    v_c := public.rb_sa_render('A client completed a purchase.', null, v_rows);
    perform public.rb_sa_queue('sa:purchase:pack_orders:' || new.id::text, new.client_id, v_region,
      'Purchase: ' || public.rb_cr_money(v_paid) || ' — ' || public.rb_sa_short_name(new.client_id) || ' · ' || public.rb_sa_clean(v_item, 60), v_c);
  exception when others then
    raise warning 'rb_sa_on_pack_order_paid: alert skipped (order %): %', new.id, sqlerrm;
  end;
  return null;
end $function$;

-- Restore rb_ensure_my_client to the San Diego-only blank-location fill.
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
  if public.rb_sd_needs_verify() then
    return jsonb_build_object('ok',false,'code','verify_email','message','Please confirm your email to open your family account.','email_masked',public.rb_sd_mask_email(v_email));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('rb:client|' || v_email, 0));
  v_id := public.rb_family_root(public.rb_family_holder(v_email));
  if v_id is not null then
    select * into c from public.clients where id = v_id;
    if c.client_type = 'Prospect' and coalesce(trim(c.first_name),'') = '' and coalesce(trim(p_first),'') <> '' then
      update public.clients set first_name = left(trim(p_first),80),
             last_name = case when coalesce(trim(last_name),'') = '' then left(trim(coalesce(p_last,'')),80) else last_name end
       where id = v_id;
      if to_jsonb(c) ? 'phone' and coalesce(trim(p_phone),'') <> '' then
        execute 'update public.clients set phone = $1 where id = $2 and coalesce(trim(phone),'''') = '''''
          using left(trim(p_phone),40), v_id;
      end if;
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
    if v_dob is not null then
      update public.clients set dob = left(v_dob, 32)
       where id = v_id and coalesce(trim(dob),'') = '';
    end if;
    if v_loc is not null and (v_loc ilike '%san diego%' or v_loc ilike '%refine sd%' or v_loc = 'SD') then
      update public.clients set location = 'San Diego - Refine SD'
       where id = v_id and coalesce(trim(location),'') = '';
    end if;
    select * into c from public.clients where id = v_id;
    return jsonb_build_object('ok',true,'created',false,'client',to_jsonb(c));
  end if;
  select string_agg(quote_ident(k), ',' order by k), string_agg(quote_nullable(v), ',' order by k) into v_cols, v_vals
    from jsonb_each_text(jsonb_build_object('email', v_email, 'client_type', 'Prospect',
           'first_name', coalesce(left(trim(p_first),80),''), 'last_name', coalesce(left(trim(p_last),80),''),
           'phone', coalesce(left(trim(p_phone),40),''))) e(k, v)
   where exists (select 1 from information_schema.columns where table_schema='public' and table_name='clients' and column_name=e.k);
  execute format('insert into public.clients (%s) values (%s) returning *', v_cols, v_vals) into c;
  if v_dob is not null then
    update public.clients set dob = left(v_dob, 32) where id = c.id and coalesce(trim(dob),'') = '';
  end if;
  if v_loc is not null and (v_loc ilike '%san diego%' or v_loc ilike '%refine sd%' or v_loc = 'SD') then
    update public.clients set location = 'San Diego - Refine SD' where id = c.id and coalesce(trim(location),'') = '';
  end if;
  select * into c from public.clients where id = c.id;
  return jsonb_build_object('ok',true,'created',true,'client',to_jsonb(c));
end
$function$;

revoke all on function public.rb_ensure_my_client(text, text, text, text, text) from public;
grant execute on function public.rb_ensure_my_client(text, text, text, text, text) to authenticated, service_role;

-- Restore receipt functions to the pre-change definitions (no Location row on pack receipts;
-- class/private confirmations keep the previous San Diego fallback and SD region stamp).
create or replace function public.rb_queue_pack_receipt(p_order uuid, p_card_brand text DEFAULT NULL::text, p_card_last4 text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  o public.pack_orders; pr public.products; p public.passes; pl public.clients; r record; sh record;
  v_base numeric; v_sur numeric; v_tot numeric; v_lbl text; v_exp date; v_credits text; v_exp_txt text;
  v_card text; v_paid text; v_hi text; v_url text; v_html text; v_text text; v_subj text; v_ref text; v_tbl text; v_who text; v_note text;
begin
  select * into o from public.pack_orders where id = p_order;
  if not found or o.status <> 'paid' then return null; end if;
  select * into pr from public.products where id = o.product_id;
  if not found then return null; end if;
  if not public.rb_cr_region_ok(o.client_id, pr.location) then return null; end if;
  select * into r from public.rb_cr_recipient(o.client_id);
  if r.email is null then return null; end if;
  select * into pl from public.clients where id = o.client_id;
  if o.pass_id is not null then select * into p from public.passes where id::text = o.pass_id; end if;
  select * into sh from public.rb_product_pass_shape(pr);

  v_base := round(coalesce(o.amount, 0), 2);
  v_sur  := round(greatest(coalesce(o.surcharge_amount, 0), 0), 2);
  v_tot  := v_base + v_sur;
  select 'Card surcharge (' || trim(to_char(surcharge_pct, 'FM990.##')) || '%)' into v_lbl from public.rb_settings where id = 1;
  v_exp := case when p.id is not null then public.rb_eff_exp(p) else sh.p_expires end;
  v_exp_txt := case when v_exp is null then 'No expiry' else to_char(v_exp, 'FMMonth FMDD, YYYY') end;
  v_credits := case when coalesce(pr.recurring, false) then 'Membership' || case when sh.p_credits > 1 then ' · ' || sh.p_credits || ' classes / month' else ' · unlimited classes' end
                    when pr.applies_to = 'appointment' then sh.p_credits || ' private lesson credit' || case when sh.p_credits = 1 then '' else 's' end
                    else sh.p_credits || ' class credit' || case when sh.p_credits = 1 then '' else 's' end end
            || case when coalesce(o.shared, false) then ' (shared with your family)' else '' end;
  v_card := case when nullif(btrim(coalesce(p_card_last4, '')), '') is not null
                 then coalesce(initcap(nullif(btrim(p_card_brand), '')), 'Card') || ' •••• ' || right(btrim(p_card_last4), 4) end;
  v_paid := to_char(coalesce(o.paid_at, now()) at time zone coalesce(public.rb_tz(pr.location), 'America/Los_Angeles'), 'FMMon FMDD, YYYY FMHH12:MI AM') || ' ' || public.rb_cr_tz_label(pr.location);
  v_ref := upper(left(o.id::text, 8));
  v_hi := coalesce(r.first_name, 'there');
  v_who := coalesce(nullif(btrim(coalesce(pl.first_name, '') || ' ' || coalesce(pl.last_name, '')), ''), 'your player');
  v_url := public.rb_cr_manage_url();
  v_note := case when coalesce(pr.recurring, false) then ''
                 else case when coalesce(o.shared, false) then 'These credits are shared across your family account. ' else '' end
                      || 'Pack credits expire ' || coalesce((select credit_expiry_months from public.rb_settings where id = 1), 6) || ' months after purchase. ' end
         || 'Questions about this charge? Contact Refine Soccer.';
  v_subj := case when v_tot = 0 then 'Your Refine Soccer order: ' || pr.name else 'Your Refine Soccer receipt: ' || pr.name || ' (' || public.rb_cr_money(v_tot) || ')' end;

  v_tbl := '<table style="border-collapse:collapse;font-size:14px;width:100%">'
    || public.rb_cr_row(pr.name, public.rb_cr_money(v_base))
    || case when v_sur > 0 then public.rb_cr_row(coalesce(v_lbl, 'Card surcharge'), public.rb_cr_money(v_sur)) else '' end
    || '<tr><td style="padding:7px 16px 5px 0;border-top:1px solid #ddd"><b>Total charged</b></td><td style="padding:7px 0 5px;text-align:right;border-top:1px solid #ddd"><b>' || public.rb_cr_money(v_tot) || '</b></td></tr>'
    || '</table>'
    || '<table style="border-collapse:collapse;font-size:14px;width:100%;margin-top:12px">'
    || public.rb_cr_row('Added', v_credits)
    || public.rb_cr_row('For', v_who)
    || public.rb_cr_row(case when coalesce(pr.recurring, false) then 'Valid' else 'Credits expire' end, v_exp_txt)
    || case when v_card is not null then public.rb_cr_row('Paid with', v_card) else '' end
    || public.rb_cr_row('Date', v_paid)
    || public.rb_cr_row('Order', v_ref)
    || case when nullif(o.provider_ref, '') is not null then public.rb_cr_row('Payment ref', o.provider_ref) else '' end
    || '</table>';

  v_html := public.rb_cr_shell('Receipt for ' || pr.name || ' — ' || public.rb_cr_money(v_tot),
       '<p>Hi ' || public.rb_html_esc(v_hi) || ',</p>'
    || '<p>Thanks for your purchase. Your credits are ready to use.</p>'
    || v_tbl
    || '<p style="text-align:center;margin:24px 0"><a href="' || public.rb_html_esc(v_url) || '" style="background:#2E7DFF;color:#fff;text-decoration:none;font-weight:700;padding:12px 24px;border-radius:9px;display:inline-block">Book a session</a></p>'
    || case when v_sur > 0 then '<p style="color:#6b7280;font-size:12px">Refine Soccer adds this surcharge to credit card payments. It is not more than our cost of accepting the card. There is no surcharge on debit or prepaid cards.</p>' else '' end
    || '<p style="color:#6b7280;font-size:12px">' || public.rb_html_esc(v_note) || '</p>');

  v_text := 'Hi ' || v_hi || E',\n\nThanks for your purchase. Your credits are ready to use.\n\n'
    || rpad(pr.name, 34) || ' ' || public.rb_cr_money(v_base) || E'\n'
    || case when v_sur > 0 then rpad(coalesce(v_lbl, 'Card surcharge'), 34) || ' ' || public.rb_cr_money(v_sur) || E'\n' else '' end
    || rpad('Total charged', 34) || ' ' || public.rb_cr_money(v_tot) || E'\n\n'
    || 'Added:          ' || v_credits || E'\n'
    || 'For:            ' || v_who || E'\n'
    || case when coalesce(pr.recurring, false) then 'Valid:          ' else 'Credits expire: ' end || v_exp_txt || E'\n'
    || case when v_card is not null then 'Paid with:      ' || v_card || E'\n' else '' end
    || 'Date:           ' || v_paid || E'\n'
    || 'Order:          ' || v_ref || E'\n'
    || case when nullif(o.provider_ref, '') is not null then 'Payment ref:    ' || o.provider_ref || E'\n' else '' end
    || E'\nBook a session: ' || v_url || E'\n\n'
    || case when v_sur > 0 then E'Refine Soccer adds this surcharge to credit card payments. It is not more than our cost of accepting the card. There is no surcharge on debit or prepaid cards.\n\n' else '' end
    || v_note || E'\n\nRefine Soccer Training · San Diego';

  return public.rb_cr_queue(r.email, o.client_id, 'pack_receipt', 'order:' || o.id::text, 'SD', v_subj, v_html, v_text);
end
$function$;
