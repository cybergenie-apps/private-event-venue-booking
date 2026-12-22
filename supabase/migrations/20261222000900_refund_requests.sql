create table public.app_refund_requests (
  id uuid primary key,
  payment_id uuid not null references public.app_payments(id),
  record_id uuid not null references public.app_records(id),
  actor_id uuid not null references public.app_profiles(id),
  requested_amount integer,
  amount integer not null check(amount>0),
  base_refunded integer not null check(base_refunded>=0),
  provider_intent text not null,
  provider_refund text unique,
  provider_status text,
  needs_lookup boolean not null default false,
  acknowledged_at timestamptz,
  status text not null default 'pending' check(status in ('pending','requested','settled','failed')),
  created_at timestamptz not null default now()
);
create unique index app_one_outstanding_refund on public.app_refund_requests(payment_id) where status in ('pending','requested');
alter table public.app_refund_requests enable row level security;
revoke all on public.app_refund_requests from public,anon,authenticated,service_role;
grant select,insert,update on public.app_refund_requests to service_role;

create function public.app_prepare_refund(p_actor uuid,p_record uuid,p_payment uuid,p_key uuid,p_requested integer)
returns public.app_refund_requests language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  payment public.app_payments;
  operation public.app_refund_requests;
  cents integer;
begin
  if not exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: A manager is needed to request a refund.';
  end if;
  item:=public.app_lock_billing_record(p_record);
  select * into payment from public.app_payments where id=p_payment and record_id=p_record for update;
  if item.id is null or payment.id is null or payment.tender<>'stripe' then
    raise exception 'PAYMENT: This payment is unavailable.';
  end if;
  select * into operation from public.app_refund_requests where id=p_key for update;
  if operation.id is not null then
    if operation.payment_id<>p_payment or operation.record_id<>p_record or operation.requested_amount is distinct from p_requested then
      raise exception 'PAYMENT: This refund request was already used for different details.';
    end if;
    if (operation.status='pending' and (operation.created_at<=now()-interval '23 hours' or payment.refunded<>operation.base_refunded)) or
      (operation.status in ('pending','requested') and payment.review_required) then
      update public.app_refund_requests set needs_lookup=true where id=operation.id returning * into operation;
    end if;
    return operation;
  end if;
  if exists(select 1 from public.app_refund_requests where payment_id=p_payment and (status in ('pending','requested') or acknowledged_at is null)) then
    raise exception 'PAYMENT: An earlier refund is awaiting confirmation. Retry the original request or reconcile it first.';
  end if;
  cents:=coalesce(p_requested,coalesce(payment.received_amount,payment.amount)-payment.refunded);
  if payment.provider_intent is null or payment.paid_at is null or payment.status not in ('paid','issue') or
    payment.review_required or (select count(*) from public.app_payments where provider_intent=payment.provider_intent)<>1 or (payment.status='issue' and payment.received_currency is distinct from payment.currency) then
    raise exception 'REFUND_INPUT: Reconcile this payment with the provider before requesting a refund.';
  end if;
  if cents<=0 or cents>coalesce(payment.received_amount,payment.amount)-payment.refunded then
    raise exception 'REFUND_INPUT: Enter a refund within the remaining received amount.';
  end if;
  insert into public.app_refund_requests(id,payment_id,record_id,actor_id,requested_amount,amount,base_refunded,provider_intent)
    values(p_key,p_payment,p_record,p_actor,p_requested,cents,payment.refunded,payment.provider_intent) returning * into operation;
  return operation;
end;
$$;

create function public.app_record_refund_result(p_key uuid,p_provider text,p_intent text,p_amount integer,p_status text)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare
  operation public.app_refund_requests;
  payment public.app_payments;
  provider_state text;
begin
  select * into operation from public.app_refund_requests where id=p_key;
  if operation.id is null then return 'unmatched'; end if;
  perform public.app_lock_billing_record(operation.record_id);
  select * into payment from public.app_payments where id=operation.payment_id for update;
  select * into operation from public.app_refund_requests where id=p_key for update;
  if operation.id is null then return 'unmatched'; end if;
  if operation.provider_intent is distinct from p_intent or operation.amount<>p_amount or
    (operation.provider_refund is not null and operation.provider_refund<>p_provider) then
    update public.app_payments set review_required=true where id=operation.payment_id;
    update public.app_refund_requests set needs_lookup=true where id=operation.id;
    perform public.app_reconcile_invoice(operation.record_id);
    insert into public.app_events(record_id,type,detail) values(operation.record_id,'payment_needs_review',
      jsonb_build_object('refund_request',operation.id,'reason','provider refund evidence mismatch'));
    return 'unmatched';
  end if;
  if operation.provider_refund is null then
    insert into public.app_events(record_id,actor_id,type,detail) values(operation.record_id,operation.actor_id,'refund_requested',
      jsonb_build_object('amount',operation.amount,'provider_status',p_status,'request',operation.id));
  end if;
  provider_state:=case when operation.provider_status in ('succeeded','failed','canceled') then operation.provider_status else p_status end;
  update public.app_refund_requests set provider_refund=p_provider,provider_status=provider_state,needs_lookup=false,
    status=case when status in ('settled','failed') then status
      when provider_state in ('failed','canceled') then 'failed'
      when provider_state='succeeded' and not payment.review_required and payment.refunded>=base_refunded+amount then 'settled'
      else 'requested' end
    where id=p_key returning * into operation;
  return operation.status;
end;
$$;

create function public.app_ack_refund(p_actor uuid,p_record uuid,p_payment uuid,p_key uuid) returns void
language plpgsql set search_path=public,pg_catalog as $$
begin
  if not exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'ACCESS: A manager is needed to acknowledge a refund.';
  end if;
  perform public.app_lock_billing_record(p_record);
  perform id from public.app_payments where id=p_payment and record_id=p_record for update;
  update public.app_refund_requests set acknowledged_at=coalesce(acknowledged_at,now())
    where id=p_key and payment_id=p_payment and record_id=p_record and status in ('settled','failed');
  if not found then raise exception 'PAYMENT: Wait for the provider result before acknowledging this refund.'; end if;
end;
$$;
revoke all on function public.app_ack_refund(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.app_ack_refund(uuid,uuid,uuid,uuid) to service_role;

create function public.app_settle_refund_requests() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
begin
  if new.refunded>old.refunded and not new.review_required then
    update public.app_refund_requests set status='settled' where payment_id=new.id and status in ('pending','requested')
      and provider_refund is not null and provider_status='succeeded' and new.refunded>=base_refunded+amount;
  end if;
  return new;
end;
$$;
create trigger app_settle_refund_requests after update of refunded on public.app_payments
  for each row execute function public.app_settle_refund_requests();

revoke all on function public.app_prepare_refund(uuid,uuid,uuid,uuid,integer),
  public.app_record_refund_result(uuid,text,text,integer,text),public.app_settle_refund_requests() from public,anon,authenticated;
grant execute on function public.app_prepare_refund(uuid,uuid,uuid,uuid,integer),
  public.app_record_refund_result(uuid,text,text,integer,text) to service_role;

drop function public.app_reverse_offline_payment(uuid,uuid,uuid,text);
create function public.app_reverse_offline_payment(p_actor uuid,p_record uuid,p_payment uuid,p_reason text,p_batch uuid default null)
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
  if exists(select 1 from public.app_venue_receipt_items where payment_id=payment.id and
      receipt_id is distinct from p_batch) then
    raise exception 'PAYMENT: Reverse the entire allocated receipt from the event’s Customer tools.';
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

create or replace function public.app_reverse_venue_receipt(p_user uuid,p_event uuid,p_receipt uuid,p_reason text)
returns uuid language plpgsql set search_path=public,pg_catalog as $$
declare receipt public.app_venue_receipts; item public.app_venue_receipt_items;
begin
  if not exists(select 1 from public.app_profiles where id=p_user and active and role in ('owner','manager'))
    or length(trim(p_reason)) not between 2 and 400 then raise exception 'PAYMENT: A manager and a reason are needed to reverse a receipt.';end if;
  perform id from public.app_records where id=p_event and kind='event' for update;
  select * into receipt from public.app_venue_receipts where id=p_receipt and event_id=p_event for update;
  if receipt.id is null then raise exception 'PAYMENT: This receipt is unavailable.';end if;
  if receipt.reversed_at is not null then return receipt.id;end if;
  for item in select * from public.app_venue_receipt_items where receipt_id=receipt.id order by invoice_id loop
    perform public.app_reverse_offline_payment(p_user,item.invoice_id,item.payment_id,p_reason,receipt.id);
  end loop;
  update public.app_venue_receipts set reversed_at=now(),reversed_by=p_user,reversal_reason=p_reason where id=receipt.id;
  insert into public.app_events(record_id,type,actor_id,detail) values(p_event,'receipt_reversed',p_user,
    jsonb_build_object('receipt',receipt.id,'reason',p_reason));
  return receipt.id;
end;
$$;

revoke all on function public.app_reverse_offline_payment(uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.app_reverse_offline_payment(uuid,uuid,uuid,text,uuid) to service_role;
