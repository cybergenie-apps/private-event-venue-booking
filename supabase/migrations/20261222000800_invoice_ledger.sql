alter table public.app_payments add column audience jsonb,
  add column received_amount integer check(received_amount>=0),
  add column received_currency text,
  add column review_required boolean not null default false;
alter table public.app_payments drop constraint app_payments_check;
alter table public.app_payments add constraint app_payments_refunded_check
  check(refunded>=0 and refunded<=greatest(amount,coalesce(received_amount,amount)));
update public.app_payments set received_amount=amount,received_currency=currency where paid_at is not null and status in ('paid','refunded');
update public.app_payments p set received_amount=(e.detail->>'received')::integer
  from public.app_events e where p.status='issue' and e.type='payment_needs_review' and e.detail->>'payment'=p.id::text
    and e.detail->>'received' ~ '^[0-9]+$';

create table public.app_pending_stripe_refunds (
  intent text primary key,
  amount integer not null check(amount>=0),
  currency text not null,
  updated_at timestamptz not null default now()
);
alter table public.app_pending_stripe_refunds enable row level security;
revoke all on public.app_pending_stripe_refunds from public,anon,authenticated;
grant select,insert,update,delete on public.app_pending_stripe_refunds to service_role;

create function public.app_lock_billing_record(p_record uuid) returns public.app_records
language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  parent uuid;
begin
  select * into item from public.app_records where id=p_record;
  if item.kind='invoice' and item.parent_id is not null then
    parent:=item.parent_id;
    perform id from public.app_records where id=parent and kind='event' for no key update;
  end if;
  select * into item from public.app_records where id=p_record for update;
  if parent is not null and item.parent_id is distinct from parent then
    raise exception 'STALE: The billing record changed. Refresh and retry.';
  end if;
  return item;
end;
$$;

create function public.app_invoice_can_void(p_record uuid) returns boolean
language sql stable set search_path=public,pg_catalog as $$
  select not exists(select 1 from public.app_payments where record_id=p_record and
    (status in ('open','issue') or review_required or (status in ('paid','refunded') and amount>refunded)));
$$;

create function public.app_booking_void_requires_review(p_event uuid) returns boolean
language sql stable set search_path=public,pg_catalog as $$
  select exists(select 1 from public.app_records where parent_id=p_event and kind='invoice' and status='void'
    and data->>'invoice_stage' in ('deposit','balance','installment') and not public.app_invoice_can_void(id));
$$;

create function public.app_invoice_checkout_ready(p_record uuid) returns boolean
language sql stable set search_path=public,pg_catalog as $$
  select coalesce((select item.kind<>'invoice' or item.parent_id is null or (
    booking.kind='event' and booking.customer_id=item.customer_id and booking.location_id is not distinct from item.location_id and
    (coalesce(item.data->>'invoice_stage','') not in ('deposit','balance','installment') or not public.app_booking_void_requires_review(booking.id)) and
    (item.data->>'invoice_stage' is distinct from 'deposit' or
      (booking.status in ('accepted','confirmed','completed') and (booking.hold_until is null or booking.hold_until>now()))))
    from public.app_records item left join public.app_records booking on booking.id=item.parent_id where item.id=p_record),false);
$$;

create function public.app_reconcile_invoice(p_record uuid) returns public.app_records
language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  posted integer;
  review boolean;
  due date;
  next_status text;
begin
  select * into item from public.app_records where id=p_record and kind='invoice' for update;
  if item.id is null then return null; end if;
  select coalesce(sum(amount-refunded) filter (where status in ('paid','refunded')),0)::integer,
    coalesce(bool_or(status='issue' or review_required),false) into posted,review from public.app_payments where record_id=item.id;
  review:=review or (item.status='void' and not public.app_invoice_can_void(item.id));
  due:=(item.data->>'due_on')::date;
  next_status:=case when item.status in ('open','overdue','paid') then
    case when item.amount_cents>0 and posted>=item.amount_cents then 'paid'
      when due<(now() at time zone coalesce(item.data->>'timezone','America/Los_Angeles'))::date then 'overdue' else 'open' end
    else item.status end;
  update public.app_records set status=next_status,data=data||jsonb_build_object('paid_cents',posted,
    'payment_status',case when review then 'needs_review' when posted>=item.amount_cents and item.amount_cents>0 then 'paid'
      when posted>0 then 'partial' else 'unpaid' end),version=version+1,updated_at=now()
    where id=item.id returning * into item;
  return item;
end;
$$;

-- An intent linked to multiple payment rows requires operator reconciliation.
create function public.app_flag_intent_conflict(p_intent text) returns void
language plpgsql set search_path=public,pg_catalog as $$
declare
  payment public.app_payments;
  item public.app_records;
begin
  for payment in select * from public.app_payments where provider_intent=p_intent order by record_id,id loop
    item:=public.app_lock_billing_record(payment.record_id);
    update public.app_payments set review_required=true where id=payment.id;
    if item.kind='invoice' then perform public.app_reconcile_invoice(item.id);
    else update public.app_records set data=data||jsonb_build_object('payment_status','needs_review'),
      version=version+1,updated_at=now() where id=item.id; end if;
    insert into public.app_events(record_id,type,detail) values(item.id,'payment_needs_review',
      jsonb_build_object('payment',payment.id,'reason','ambiguous payment intent'));
  end loop;
end;
$$;
revoke all on function public.app_flag_intent_conflict(text) from public,anon,authenticated;
grant execute on function public.app_flag_intent_conflict(text) to service_role;

create function public.app_remember_stripe_refund(p_intent text,p_amount integer,p_currency text) returns void
language sql set search_path=public,pg_catalog as $$
  insert into public.app_pending_stripe_refunds(intent,amount,currency) values(p_intent,p_amount,p_currency)
    on conflict(intent) do update set amount=greatest(app_pending_stripe_refunds.amount,excluded.amount),
      currency=case when app_pending_stripe_refunds.currency=excluded.currency then excluded.currency else 'mismatch' end,updated_at=now();
$$;

revoke all on function public.app_lock_billing_record(uuid),public.app_invoice_checkout_ready(uuid),
  public.app_invoice_can_void(uuid),public.app_booking_void_requires_review(uuid),
  public.app_reconcile_invoice(uuid),public.app_remember_stripe_refund(text,integer,text) from public,anon,authenticated;
grant execute on function public.app_lock_billing_record(uuid),public.app_invoice_checkout_ready(uuid),
  public.app_invoice_can_void(uuid),public.app_booking_void_requires_review(uuid),
  public.app_reconcile_invoice(uuid),public.app_remember_stripe_refund(text,integer,text) to service_role;

create or replace function public.app_begin_payment(p_record uuid,p_version integer,p_purpose text,p_amount integer,
  p_period text,p_target text) returns public.app_payments
language plpgsql set search_path = public, pg_catalog as $$
declare
  row_data public.app_records;
  result public.app_payments;
  scope jsonb;
  posted integer;
begin
  row_data:=public.app_lock_billing_record(p_record);
  if row_data.id is null or row_data.version <> p_version or row_data.status in ('cancelled','archived','refunded','void','declined','ended')
    or row_data.hold_until <= now() then
    raise exception 'PAYMENT: The record changed or its hold expired. Refresh it before collecting payment.';
  end if;
  if row_data.kind='invoice' then
    if not public.app_invoice_checkout_ready(row_data.id) or row_data.status not in ('open','overdue') then
      raise exception 'PAYMENT: This invoice is unavailable for checkout. Contact the venue.';
    end if;
    if row_data.parent_id is not null then
      scope:=public.app_guest_audience(row_data.id);
      if scope is null then raise exception 'PAYMENT: Confirm the customer before starting checkout.'; end if;
    end if;
    select coalesce(sum(amount-refunded),0)::integer into posted from public.app_payments
      where record_id=row_data.id and status in ('paid','refunded');
    if p_amount<>row_data.amount_cents-posted or p_amount<=0 or p_purpose<>'invoice' then
      raise exception 'PAYMENT: The invoice balance changed. Refresh before collecting payment.';
    end if;
  end if;
  if exists (select 1 from public.app_payments where record_id = p_record and purpose = p_purpose and (status = 'issue' or review_required)) then
    raise exception 'PAYMENT: This charge has already been collected or needs reconciliation.';
  end if;
  select * into result from public.app_payments
    where record_id = p_record and purpose = p_purpose and status = 'open' for update;
  if result.id is not null then
    if result.review_required or result.audience is distinct from scope then
      raise exception 'PAYMENT: An earlier checkout needs reconciliation. Contact the venue.';
    end if;
    if result.amount <> p_amount then
      raise exception 'PAYMENT: A checkout for an earlier amount is still open. Resolve it before charging again.';
    end if;
    return result;
  end if;
  insert into public.app_payments (record_id,purpose,amount,currency,period,target_status,audience)
    values (p_record,p_purpose,p_amount,'usd',p_period,p_target,scope) returning * into result;
  return result;
end
$$;

create or replace function public.app_apply_payment(p_event_id text,p_payment uuid,p_category text,p_amount integer,
  p_currency text,p_checkout text,p_intent text,p_subscription text,p_occurred_at bigint default 0)
returns text language plpgsql set search_path = public, pg_catalog as $$
declare
  pay public.app_payments;
  item public.app_records;
  state text;
  paid_total integer;
  pending public.app_pending_stripe_refunds;
  refunded_cents integer:=0;
  scope jsonb;
  needs_review boolean:=false;
  intent_conflict boolean:=false;
begin
  if p_intent is not null then perform pg_advisory_xact_lock(hashtextextended(p_intent,47)); end if;
  insert into public.app_provider_events(provider,id,category) values ('stripe',p_event_id,p_category)
    on conflict do nothing;
  if not found then return 'duplicate'; end if;
  if p_category='refund' and p_intent is not null then
    if p_amount<0 or p_currency is null then return 'unmatched'; end if;
    if p_payment is null then
      select min(id::text)::uuid into p_payment from public.app_payments where provider_intent=p_intent
        having count(*)=1;
    end if;
    if p_payment is null then
      perform public.app_remember_stripe_refund(p_intent,p_amount,p_currency);
      if (select count(*) from public.app_payments where provider_intent=p_intent)>1 then
        perform public.app_flag_intent_conflict(p_intent);
        return 'needs_review';
      end if;
      return 'pending';
    end if;
  end if;
  select * into pay from public.app_payments where id = p_payment;
  if pay.id is null or pay.tender <> 'stripe' then return 'unlinked'; end if;
  -- Payment creation follows the same record-then-payment lock order.
  item:=public.app_lock_billing_record(pay.record_id);
  select * into pay from public.app_payments where id = p_payment for update;
  if p_category = 'refund' then
    if pay.provider_intent is distinct from p_intent then return 'unmatched'; end if;
    if coalesce(pay.received_currency,pay.currency) is distinct from p_currency or
      p_amount>coalesce(pay.received_amount,pay.amount) then
      update public.app_payments set review_required=true where id=pay.id;
      if item.kind='invoice' then perform public.app_reconcile_invoice(item.id);
      else update public.app_records set data=data||jsonb_build_object('payment_status','needs_review'),
        version=version+1,updated_at=now() where id=item.id; end if;
      insert into public.app_events(record_id,type,detail) values(item.id,'payment_needs_review',
        jsonb_build_object('payment',pay.id,'reported_refund',p_amount,'currency',p_currency));
      return 'needs_review';
    end if;
    if pay.paid_at is null then
      perform public.app_remember_stripe_refund(p_intent,p_amount,p_currency);
      return 'pending';
    end if;
    if p_amount<=pay.refunded then return 'already_processed'; end if;
    update public.app_payments set refunded=p_amount,
      status=case when p_amount=amount and coalesce(received_amount,amount)=amount then 'refunded' else status end where id=pay.id;
    if item.kind='invoice' then
      perform public.app_reconcile_invoice(item.id);
    else
      select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
        where record_id=item.id and status in ('paid','refunded');
      update public.app_records set data=data||jsonb_build_object('paid_cents',paid_total,
        'payment_status',case when paid_total=0 then 'refunded' else 'partial' end),version=version+1,updated_at=now() where id=item.id;
    end if;
    insert into public.app_events(record_id,type,detail) values
      (item.id,'payment_refunded',jsonb_build_object('amount',p_amount,'payment',pay.id));
    return 'refunded';
  end if;

  if p_category in ('renewal','renewal_failed','subscription_ended') then
    if pay.period is null or pay.provider_subscription is null
      or pay.provider_subscription is distinct from p_subscription then return 'unmatched'; end if;
    state := case when p_category = 'renewal' then 'active'
      when p_category = 'subscription_ended' then 'ended' else 'overdue' end;
    if item.status not in ('cancelled','archived','ended') and
      p_occurred_at >= coalesce((item.data->>'last_billing_timestamp')::bigint,0) then
      update public.app_records set status=case when status = 'paused' and state <> 'ended' then status else state end, data=data ||
        jsonb_build_object('payment_status',case when p_category = 'renewal' then 'paid'
          when p_category = 'subscription_ended' then 'ended' else 'failed' end,
          'credit_cycle',coalesce((data->>'credit_cycle')::integer,0)+case when p_category = 'renewal' then 1 else 0 end,
          'last_billing_amount',p_amount,'last_billing_at',now(),'last_billing_timestamp',p_occurred_at),
        version=version+1,updated_at=now() where id=item.id;
    end if;
    insert into public.app_events (record_id,type,detail)
      values (item.id,p_category,jsonb_build_object('amount',p_amount,'payment',pay.id));
    return state;
  end if;
  if p_category='paid' and (
    (pay.provider_checkout is not null and pay.provider_checkout is distinct from p_checkout) or
    (pay.paid_at is not null and (pay.provider_intent is distinct from p_intent or
      pay.provider_subscription is distinct from p_subscription or
      coalesce(pay.received_amount,pay.amount) is distinct from p_amount or
      coalesce(pay.received_currency,pay.currency) is distinct from p_currency))) then
    update public.app_payments set review_required=true where id=pay.id;
    if item.kind='invoice' then perform public.app_reconcile_invoice(item.id);
    else update public.app_records set data=data||jsonb_build_object('payment_status','needs_review'),
      version=version+1,updated_at=now() where id=item.id; end if;
    insert into public.app_events(record_id,type,detail) values(item.id,'payment_needs_review',
      jsonb_build_object('payment',pay.id,'reason','conflicting settlement','provider_event',p_event_id,
        'checkout',p_checkout,'intent',p_intent,'received',p_amount,'currency',p_currency));
    return 'needs_review';
  end if;
  if pay.paid_at is not null or pay.status not in ('open','void') then return 'already_processed'; end if;
  if pay.provider_checkout is not null and pay.provider_checkout is distinct from p_checkout then return 'unmatched'; end if;
  if p_category = 'expired' then
    update public.app_payments set status='void' where id=pay.id;
    if item.kind='invoice' and item.status='void' then perform public.app_reconcile_invoice(item.id); end if;
    return 'void';
  end if;
  if p_category <> 'paid' then return 'ignored'; end if;
  if item.kind='invoice' and item.parent_id is not null then
    scope:=public.app_guest_audience(item.id);
    needs_review:=scope is null or scope is distinct from pay.audience or not public.app_invoice_checkout_ready(item.id);
  end if;
  if p_intent is not null then
    select * into pending from public.app_pending_stripe_refunds where intent=p_intent;
    if pending.intent is not null then
      if pending.currency=p_currency and pending.amount<=p_amount then
        refunded_cents:=pending.amount;
      else needs_review:=true; end if;
    end if;
    if exists(select 1 from public.app_payments where provider_intent=p_intent and id<>pay.id) then
      needs_review:=true;intent_conflict:=true; end if;
  end if;
  perform id from public.app_records where id in (
    select resource_id from public.app_allocations where record_id = item.id
  ) order by id for update;
  if needs_review or pay.status='void' or p_amount is distinct from pay.amount or p_currency is distinct from pay.currency or
    item.status in ('cancelled','archived','expired','refunded','void','declined','ended') or item.hold_until <= clock_timestamp() then
    update public.app_payments set status='issue',provider_checkout=coalesce(provider_checkout,p_checkout),provider_intent=p_intent,refunded=refunded_cents,
      provider_subscription=p_subscription,paid_at=now(),received_amount=greatest(0,p_amount),received_currency=p_currency where id=pay.id;
    if intent_conflict then perform public.app_flag_intent_conflict(p_intent);
    elsif item.kind='invoice' then perform public.app_reconcile_invoice(item.id);
    else update public.app_records set data = data || jsonb_build_object('payment_status','needs_review'),
      version=version+1,updated_at=now() where id=item.id; end if;
    insert into public.app_events (record_id,type,detail)
      values (item.id,'payment_needs_review',jsonb_build_object('payment',pay.id,'received',p_amount,'refunded',refunded_cents));
    if pending.intent is not null and refunded_cents=pending.amount then
      delete from public.app_pending_stripe_refunds where intent=p_intent;
    end if;
    return 'needs_review';
  end if;
  update public.app_payments set status=case when refunded_cents=amount then 'refunded' else 'paid' end,
    provider_checkout=coalesce(provider_checkout,p_checkout),provider_intent=p_intent,provider_subscription=p_subscription,
    paid_at=now(),received_amount=p_amount,received_currency=p_currency,refunded=refunded_cents
    where id=pay.id;
  if pending.intent is not null then
    delete from public.app_pending_stripe_refunds where intent=p_intent;
    insert into public.app_events(record_id,type,detail) values(item.id,'payment_refunded',
      jsonb_build_object('amount',refunded_cents,'payment',pay.id));
  end if;
  if item.kind='invoice' then
    perform public.app_reconcile_invoice(item.id);
  else
    select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
      where record_id=item.id and status in ('paid','refunded');
    update public.app_records set status=coalesce(pay.target_status,status),
      hold_until=case when pay.target_status in ('confirmed','reserved') then null else hold_until end,
      data=data||jsonb_build_object('paid_cents',paid_total,
        'payment_status',case when paid_total>=greatest(item.amount_cents,p_amount) then 'paid' else 'partial' end),
      version=version+1,updated_at=now() where id=item.id;
  end if;
  if pay.target_status in ('confirmed','reserved') then
    update public.app_allocations set expires_at = null where record_id=item.id;
  end if;
  insert into public.app_events (record_id,type,detail)
    values (item.id,'payment_received',jsonb_build_object('amount',p_amount,'payment',pay.id));
  return 'paid';
end
$$;

create or replace function public.app_record_offline_payment(
  p_actor uuid,p_record uuid,p_key uuid,p_amount integer,p_tender text,p_note text,
  p_received timestamptz,p_purpose text,p_target text
) returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  item public.app_records;
  prior public.app_payments;
  paid_total integer;
begin
  item:=public.app_lock_billing_record(p_record);
  if item.id is null then raise exception 'PAYMENT: This billing record is unavailable.'; end if;
  select * into prior from public.app_payments where id=p_key;
  if prior.id is not null then
    if prior.record_id<>p_record or prior.amount<>p_amount or prior.tender<>p_tender or prior.reference is distinct from p_note
      or prior.paid_at is distinct from p_received then
      raise exception 'PAYMENT: This payment request has already been used.';
    end if;
    return item;
  end if;
  if not exists (select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: A manager is needed to record offline payments.';
  end if;
  if item.kind not in ('invoice','pass','reservation','sale') or item.status not in ('open','overdue','pending','confirmed')
      or item.hold_until <= clock_timestamp() then
    raise exception 'PAYMENT: This record does not currently accept payment.';
  end if;
  if p_tender not in ('cash','check','bank','other') or p_amount is null or p_amount<=0 then
    raise exception 'PAYMENT: Enter a positive amount and choose a tender.';
  end if;
  if exists (select 1 from public.app_payments where record_id=item.id and (status in ('open','issue') or review_required)) then
    raise exception 'PAYMENT: Finish or expire the active online checkout before recording an offline payment.';
  end if;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id=item.id and status in ('paid','refunded');
  if p_amount > item.amount_cents - paid_total then
    raise exception 'PAYMENT: This receipt exceeds the remaining balance.';
  end if;
  insert into public.app_payments (id,record_id,purpose,amount,currency,status,tender,reference,paid_at,recorded_by,received_amount)
    values(p_key,item.id,p_purpose,p_amount,'usd','paid',p_tender,p_note,p_received,p_actor,p_amount);
  paid_total := paid_total + p_amount;
  if item.kind='invoice' then item:=public.app_reconcile_invoice(item.id);
  else
  update public.app_records set
    status = case when paid_total>=item.amount_cents then coalesce(p_target,status) else status end,
    hold_until = case when paid_total>=item.amount_cents and p_target in ('confirmed','reserved') then null else hold_until end,
    data=data || jsonb_build_object('paid_cents',paid_total,'payment_status',
      case when paid_total>=item.amount_cents then 'paid' else 'partial' end),
    version=version+1,updated_at=now() where id=item.id returning * into item;
  end if;
  if paid_total>=item.amount_cents and p_target in ('confirmed','reserved') then
    update public.app_allocations set expires_at=null where record_id=item.id;
  end if;
  insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'offline_payment_received',
    jsonb_build_object('payment',p_key,'amount',p_amount,'tender',p_tender,'received_at',p_received));
  return item;
end;
$$;

create or replace function public.app_reverse_offline_payment(p_actor uuid,p_record uuid,p_payment uuid,p_reason text)
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  item public.app_records;
  payment public.app_payments;
  paid_total integer;
begin
  if not exists (select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: A manager is needed to reverse offline payments.';
  end if;
  item:=public.app_lock_billing_record(p_record);
  select * into payment from public.app_payments where id=p_payment and record_id=p_record for update;
  if item.id is null or payment.id is null or payment.tender='stripe' then
    raise exception 'PAYMENT: This offline receipt is unavailable.';
  end if;
  if payment.status='refunded' then return item; end if;
  if exists (select 1 from public.app_payments where record_id=item.id and (status in ('open','issue') or review_required)) then
    raise exception 'PAYMENT: Finish or expire the active online checkout before reversing an offline payment.';
  end if;
  update public.app_payments set status='refunded',refunded=amount where id=payment.id;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id=item.id and status in ('paid','refunded');
  if item.kind='invoice' then item:=public.app_reconcile_invoice(item.id);
  else
  update public.app_records set status=case when kind in ('invoice','sale') and status='paid' then 'open' else status end,
    data=data || jsonb_build_object('paid_cents',paid_total,'payment_status',
      case when paid_total=0 then 'unpaid' else 'partial' end),
    version=version+1, updated_at=now() where id=item.id returning * into item;
  end if;
  insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'offline_payment_reversed',
    jsonb_build_object('payment',p_payment,'amount',payment.amount,'reason',p_reason));
  return item;
end;
$$;

create or replace function public.app_issue_venue_invoice(p_event uuid,p_actor uuid,p_stage text,p_key uuid,p_due date,p_extra integer,
  p_description text,p_scheduled boolean) returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  booking public.app_records;
  invoice public.app_records;
  issue_key text;
  document_number text;
  line_title text;
  cents integer;
  issued_total integer;
begin
  select * into booking from public.app_records where id=p_event and kind='event' for update;
  if booking.id is null or booking.status not in ('accepted','confirmed','completed') or booking.customer_id is null then
    raise exception 'PAYMENT: Accept the event and select a customer before issuing an invoice.';
  end if;
  if p_stage not in ('deposit','balance','extra','installment') then raise exception 'PAYMENT: Choose an invoice type.'; end if;
  if p_stage<>'extra' and public.app_booking_void_requires_review(booking.id) then
    raise exception 'PAYMENT: Resolve the payments on the voided booking invoice before issuing another.';
  end if;
  if p_stage in ('deposit','balance') then
    select * into invoice from public.app_records where kind='invoice' and parent_id=booking.id
      and customer_id=booking.customer_id and location_id is not distinct from booking.location_id and data->>'invoice_stage'=p_stage and status<>'void' order by created_at limit 1;
    if invoice.id is not null then
      if p_stage='deposit' and invoice.amount_cents is distinct from coalesce((booking.data->>'deposit')::integer,0) then
        raise exception 'PAYMENT: Resolve the existing deposit invoice before accepting or issuing changed deposit terms.';
      end if;
      return invoice;
    end if;
  end if;
  issue_key:=p_event::text||':'||p_stage||':'||p_key::text;
  select * into invoice from public.app_records where kind='invoice' and data->>'issue_key'=issue_key;
  if invoice.id is not null then
    if invoice.customer_id is distinct from booking.customer_id or invoice.location_id is distinct from booking.location_id then raise exception 'PAYMENT: Use a new invoice request for this customer.'; end if;
    return invoice;
  end if;
  if p_stage='installment' and not p_scheduled and p_due>(now() at time zone coalesce(booking.data->>'timezone','America/Los_Angeles'))::date then
    raise exception 'PAYMENT: The installment is not due at this venue yet.';
  end if;
  if p_stage<>'extra' and exists(select 1 from public.app_records where kind='invoice' and parent_id=booking.id
    and (customer_id is distinct from booking.customer_id or location_id is distinct from booking.location_id) and status<>'void' and data->>'invoice_stage' in ('deposit','balance','installment')) then
    raise exception 'PAYMENT: Resolve the previous customer’s booking invoices before issuing a new one.';
  end if;
  select coalesce(sum(amount_cents),0)::integer into issued_total from public.app_records
    where kind='invoice' and parent_id=booking.id and status<>'void' and customer_id=booking.customer_id and location_id is not distinct from booking.location_id
      and data->>'invoice_stage' in ('deposit','balance','installment');
  if p_stage='deposit' then
    line_title:='Booking deposit';
    cents:=least(coalesce((booking.data->>'deposit')::integer,0),booking.amount_cents-issued_total);
  elsif p_stage='balance' then
    line_title:='Remaining booking balance';
    cents:=booking.amount_cents-issued_total;
  elsif p_stage='installment' then
    line_title:=p_description;
    cents:=case when p_extra=-1 then booking.amount_cents-issued_total else p_extra end;
    if cents>booking.amount_cents-issued_total then raise exception 'PAYMENT: The installment exceeds the unbilled total.'; end if;
  else
    line_title:=p_description;
    cents:=p_extra;
  end if;
  if cents<=0 or p_due is null or coalesce(length(line_title),0)=0 then
    raise exception 'PAYMENT: Enter a due date and a positive amount with a description.';
  end if;
  document_number:='INV-'||nextval('public.app_venue_invoice_number')::text;
  insert into public.app_records(kind,title,status,data,location_id,customer_id,parent_id,amount_cents)
    values('invoice',left(document_number||' · '||booking.title,180),case when p_scheduled then 'scheduled' else 'open' end,
      jsonb_build_object('event',booking.id,'location',booking.location_id,'customer',booking.customer_id,
        'amount',cents,'line_items',jsonb_build_array(jsonb_build_object('description',line_title,'quantity',1,'unit_cents',cents)),
        'due_on',p_due,'invoice_stage',p_stage,'document_number',document_number,'send_reminders',false,
        'issue_key',issue_key,'timezone',coalesce(booking.data->>'timezone','America/Los_Angeles')),
      booking.location_id,booking.customer_id,booking.id,cents) returning * into invoice;
  insert into public.app_events(record_id,actor_id,type,detail) values
    (invoice.id,p_actor,'invoice_created',jsonb_build_object('stage',p_stage,'amount',cents,'scheduled',p_scheduled));
  return invoice;
end;
$$;


-- Repair derived invoice totals where a ledger is present. Historical paid
-- records without a ledger require operator reconciliation.
do $$
declare invoice uuid; conflicting text;
begin
  for conflicting in select provider_intent from public.app_payments where provider_intent is not null group by provider_intent having count(*)>1 loop
    perform public.app_flag_intent_conflict(conflicting);
  end loop;
  for invoice in select r.id from public.app_records r where r.kind='invoice'
    and (exists(select 1 from public.app_payments p where p.record_id=r.id and p.paid_at is not null) or
      (r.status='void' and not public.app_invoice_can_void(r.id))) loop
    perform public.app_reconcile_invoice(invoice);
  end loop;
  update public.app_records r set data=r.data||jsonb_build_object('payment_status','needs_review'),
    version=r.version+1,updated_at=now() where r.kind='invoice' and r.status='paid'
    and not exists(select 1 from public.app_payments p where p.record_id=r.id and p.paid_at is not null);
end;
$$;

create or replace function public.app_guest_demo_payment(p_token text,p_event_id text,p_payment uuid,p_category text,p_amount integer,
  p_currency text,p_checkout text,p_intent text,p_subscription text,p_occurred_at bigint)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare rid uuid;
begin
  if p_intent is not null then perform pg_advisory_xact_lock(hashtextextended(p_intent,47)); end if;
  select record_id into rid from public.app_payments where id=p_payment;
  if rid is null then raise exception 'ACCESS: This payment is unavailable.'; end if;
  perform public.app_require_guest(p_token,rid);
  return public.app_apply_payment(p_event_id,p_payment,p_category,p_amount,p_currency,p_checkout,p_intent,p_subscription,p_occurred_at);
end;
$$;


create or replace function public.app_venue_deposit_on_acceptance()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if new.kind='event' and new.status='accepted' and old.status<>'accepted' and new.customer_id is not null and
     coalesce((new.data->>'deposit')::integer,0)>0 then
    perform public.app_issue_venue_invoice(new.id,null,'deposit',gen_random_uuid(),
      (now() at time zone coalesce(new.data->>'timezone','America/Los_Angeles'))::date,0,'',false);
  end if;
  return new;
end;
$$;
