-- Payment failsafe: reuse an open pack checkout, and still grant credits if Airwallex
-- confirms payment after an abandoned order was cancelled.
-- DO NOT RUN on production until approved.
-- Does not change existing bookings, paid orders, passes, or credits.
-- Kansas City and San Diego use the same pack checkout path.

create index if not exists pack_orders_pending_reuse_idx
  on public.pack_orders (client_id, product_id, created_at desc)
  where status = 'pending';

create or replace function public.create_pack_order(p_product uuid, p_player uuid, p_shared boolean DEFAULT true, p_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare pr public.products; v_id uuid; v_d jsonb; v_own public.pack_orders;
  v_shared boolean := coalesce(p_shared, (select shared_by_default from public.rb_settings where id = 1), true);
  v_root uuid;
begin
  if not public.rb_can_act_for(p_player) then raise exception 'Not your family' using errcode = '42501'; end if;
  select * into pr from public.products where id = p_product and coalesce(active,true);
  if not found then return jsonb_build_object('ok',false,'code','no_product','message','That pack is not available.'); end if;
  if v_shared and not coalesce(pr.family_shareable,true) then v_shared := false; end if;
  -- discount code (server-side; the browser's preview is only a preview). A bad code refuses the order: it is never silently dropped.
  if nullif(btrim(coalesce(p_code,'')),'') is not null then
    v_d := public.discount_resolve(p_code, pr.id, p_player, 'pack');
    if not coalesce((v_d->>'ok')::boolean,false) then
      return jsonb_build_object('ok',false,'code','discount_'||coalesce(v_d->>'reason','invalid_code'),'reason',v_d->>'reason',
                                'message', case when v_d->>'reason' = 'wrong_facility' and nullif(v_d->>'facility','') is not null
                                                then 'This code is only valid at ' || (v_d->>'facility') || '.'
                                                else public.discount_message(v_d->>'reason') end);
    end if;
  end if;
  v_root := public.rb_family_root(p_player);
  -- one pack checkout at a time per family: a double-tap reuses the unpaid order from the last 30 minutes
  perform pg_advisory_xact_lock(hashtextextended('rb:pk|' || coalesce(v_root, p_player)::text, 0));
  select * into v_own from public.pack_orders o
   where o.client_id = p_player and o.product_id = pr.id and o.status = 'pending' and o.offer_id is null
     and o.shared is not distinct from v_shared
     and o.created_at > now() - interval '30 minutes'
     and coalesce(o.discount_code, '') = coalesce(v_d->>'code', '')
     and round(o.amount, 2) = round(coalesce((v_d->>'subtotal')::numeric, pr.price, 0), 2)
   order by o.created_at desc limit 1;
  if v_own.id is not null then
    return jsonb_build_object('ok',true,'order_id',v_own.id,'amount',v_own.amount,'name',pr.name,
                              'sessions',pr.sessions,'shared',v_own.shared,
                              'recurring',coalesce(pr.recurring,false),
                              'family_root',v_root,
                              'list_amount',pr.price,'discount',coalesce((v_d->>'discount')::numeric,0),'discount_code',v_d->>'code',
                              'discount_kind',v_d->>'kind','discount_pct',case when v_d->>'kind' = 'percent' then v_d->'amount' end,
                              'reused',true,'provider_ref',v_own.provider_ref);
  end if;
  insert into public.pack_orders (client_id, product_id, shared, amount, created_by_email, list_amount, discount_amount, discount_code_id, discount_code)
  values (p_player, pr.id, v_shared, coalesce((v_d->>'subtotal')::numeric, pr.price, 0), lower(coalesce(auth.jwt() ->> 'email','')),
          case when v_d is not null then pr.price end, (v_d->>'discount')::numeric, (v_d->>'code_id')::uuid, v_d->>'code')
  returning id into v_id;
  return jsonb_build_object('ok',true,'order_id',v_id,'amount',coalesce((v_d->>'subtotal')::numeric, pr.price),'name',pr.name,
                            'sessions',pr.sessions,'shared',v_shared,
                            'recurring',coalesce(pr.recurring,false),
                            'family_root',v_root,
                            'list_amount',pr.price,'discount',coalesce((v_d->>'discount')::numeric,0),'discount_code',v_d->>'code',
                            'discount_kind',v_d->>'kind','discount_pct',case when v_d->>'kind' = 'percent' then v_d->'amount' end);
end $function$;

create or replace function public.fulfill_pack_order(p_order uuid, p_provider text, p_provider_ref text, p_amount numeric, p_consent text DEFAULT NULL::text, p_customer text DEFAULT NULL::text, p_card_brand text DEFAULT NULL::text, p_card_last4 text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare o public.pack_orders; pr public.products; sh record; v_pid text; v_mid uuid; v_root uuid;
begin
  select * into o from public.pack_orders where id = p_order for update;
  if not found then return jsonb_build_object('ok',false,'code','no_order'); end if;
  if o.status = 'paid' then
    -- replay that carries the saved card (e.g. consent arrived on a later event): attach it once
    if p_consent is not null and p_provider = 'airwallex' then
      perform set_config('rb.billing','on',true);
      update public.memberships set payment_consent_id = p_consent, billing_owner = 'rb', provider = 'airwallex',
             airwallex_customer_id = coalesce(p_customer, airwallex_customer_id),
             card_brand = coalesce(p_card_brand, card_brand), card_last4 = coalesce(left(p_card_last4,4), card_last4)
       where order_id = o.id and payment_consent_id is null;
    end if;
    return jsonb_build_object('ok',true,'code','already_paid','pass_id',o.pass_id);
  end if;
  -- pending, or cancelled after the checkout was abandoned: a confirmed full payment still delivers.
  -- failed stays closed (short / mismatched amount).
  if o.status not in ('pending', 'cancelled') then return jsonb_build_object('ok',false,'code','bad_status','status',o.status); end if;
  -- surcharge (2026-11-29): paid must cover the TOTAL (price + recorded card fee); p_amount - fee < price == p_amount < total
  if p_amount is not null and round(p_amount - coalesce(o.surcharge_amount,0),2) < round(o.amount,2) then
    update public.pack_orders set status = 'failed' where id = o.id;
    return jsonb_build_object('ok',false,'code','amount_mismatch');
  end if;
  select * into pr from public.products where id = o.product_id;
  perform public.rb_sur_mark_tx(o.amount, o.surcharge_amount, o.total, o.card_funding);   -- stamps the purchase row rb_issue_pass writes
  select * into sh from public.rb_product_pass_shape(pr);
  v_pid := public.rb_issue_pass(o.client_id, o.shared, pr.name, sh.p_type, sh.p_credits, sh.p_weekly, sh.p_expires,
                                p_provider, o.id, o.amount, 'system:' || p_provider, null);
  update public.pack_orders set status = 'paid', paid_at = now(), provider = p_provider,
         provider_ref = coalesce(p_provider_ref, provider_ref), pass_id = v_pid where id = o.id;
  -- discount codes (draft): record the redemption in THIS transaction (never raises; no-op when the order has no code)
  perform public.discount_redeem('pack_orders', o.id);
  -- recurring product → memberships row, as clivePurchase() does. With a saved Airwallex card it is
  -- billing_owner = 'rb' (rb-worker renews it); without one it stays 'legacy' (charge-memberships / staff, as today).
  if coalesce(pr.recurring,false) then
    v_root := public.rb_family_root(o.client_id);
    perform set_config('rb.billing','on',true);
    begin
      insert into public.memberships (client_id, client_name, client_email, plan_name, price, interval, status, next_billing, last_charged,
                                      billing_owner, provider, airwallex_customer_id, payment_consent_id, card_brand, card_last4,
                                      product_id, order_id, pass_id, family_root, card_funding)
      select c.id, btrim(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'')),
             lower(coalesce(nullif(c.email,''), (select r.email from public.clients r where r.id = v_root), '')),
             pr.name, coalesce(o.list_amount, pr.price, o.amount), 'monthly', 'Active',
             case when p_consent is not null and p_provider = 'airwallex' then (current_date + interval '1 month')::date
                  else current_date + 30 end,
             current_date,
             case when p_consent is not null and p_provider = 'airwallex' then 'rb' else 'legacy' end,
             p_provider, p_customer, p_consent, p_card_brand, left(p_card_last4,4),
             pr.id, o.id, v_pid, v_root, case when p_consent is not null then o.card_funding end
        from public.clients c where c.id = o.client_id
      on conflict (order_id) where order_id is not null do nothing
      returning id into v_mid;
    exception when others then
      raise notice 'memberships insert skipped: %', sqlerrm;
    end;
  end if;
  if public.rb_cr_region_ok(o.client_id, pr.location) then
    begin
      if public.rb_queue_pack_receipt(o.id, p_card_brand, p_card_last4) is null
         and not exists (select 1 from public.rb_outbox x where x.dedupe_key like 'pack_receipt:order:' || o.id::text || ':%') then
        perform public.rb_surcharge_receipt(o.client_id, pr.name, o.amount, o.surcharge_amount, p_provider_ref);
      end if;
    exception when others then
      raise notice 'rb_queue_pack_receipt skipped: %', sqlerrm;
      perform public.rb_surcharge_receipt(o.client_id, pr.name, o.amount, o.surcharge_amount, p_provider_ref);
    end;
  else
    perform public.rb_surcharge_receipt(o.client_id, pr.name, o.amount, o.surcharge_amount, p_provider_ref);
  end if;
  return jsonb_build_object('ok',true,'code','paid','pass_id',v_pid,'credits',sh.p_credits,'membership_id',v_mid);
end $function$;
