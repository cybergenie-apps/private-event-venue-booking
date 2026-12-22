-- Bind guest access to the record, its current contact and (for child documents)
-- the event. Generations prevent an old grant from becoming valid after a change back.
alter table public.app_records add column guest_generation bigint not null default 1;
alter table public.app_portal_links add column audience jsonb;
alter table public.app_venue_signers add column audience jsonb;
alter table public.app_messages add column audience jsonb,
  add column portal_hash text, add column signer_hash text, add column signing_code_hash text,
  add column recipient_expires_at timestamptz;

update public.app_portal_links set expires_at=least(expires_at,now());
update public.app_venue_signers set expires_at=least(expires_at,now()),code_hash=null,code_expires=null
  where signed_at is null and declined_at is null;
update public.app_messages set status='suppressed',leased_at=null
  where status in ('queued','sending','retry');

create function public.app_guest_generation() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
begin
  if old.customer_id is distinct from new.customer_id or old.parent_id is distinct from new.parent_id or
    old.location_id is distinct from new.location_id or
    (old.kind='customer' and (old.status is distinct from new.status or
      old.data->'email' is distinct from new.data->'email' or old.data->'phone' is distinct from new.data->'phone' or
      old.data->'identity_state' is distinct from new.data->'identity_state')) then
    new.guest_generation:=old.guest_generation+1;
  end if;
  return new;
end;
$$;
create trigger app_guest_generation before update on public.app_records
  for each row execute function public.app_guest_generation();

create function public.app_guest_audience(p_record uuid,p_signing boolean default false)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  booking public.app_records;
  contact public.app_records;
begin
  select * into item from public.app_records where id=p_record;
  if item.id is null then return null; end if;
  -- Batch receipts and agreement operations lock the event before its child documents.
  if item.kind in ('invoice','agreement') then
    select * into booking from public.app_records where id=item.parent_id and kind='event' for no key update;
  end if;
  select * into item from public.app_records where id=p_record for no key update;
  if item.id is null or item.customer_id is null or
    (p_signing and item.kind<>'agreement') or
    (not p_signing and item.kind not in ('inquiry','event','invoice')) or
    (item.kind='invoice' and item.status not in ('open','overdue','paid')) then return null; end if;
  if item.kind in ('invoice','agreement') and (booking.id is null or booking.id is distinct from item.parent_id or
    booking.customer_id is distinct from item.customer_id or booking.location_id is distinct from item.location_id) then return null; end if;
  select * into contact from public.app_records where id=item.customer_id and kind='customer' and status='active' for no key update;
  if contact.id is null then return null; end if;
  return jsonb_build_object('record',item.id,'generation',item.guest_generation,
    'customer',contact.id,'contact_generation',contact.guest_generation,
    'event',booking.id,'event_generation',booking.guest_generation);
end;
$$;

create function public.app_bind_portal_link() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
declare
  current_audience jsonb;
begin
  current_audience:=public.app_guest_audience(new.record_id);
  if current_audience is null or (new.audience is not null and new.audience<>current_audience) then
    raise exception 'ACCESS: This customer link is unavailable.';
  end if;
  new.audience:=current_audience;
  return new;
end;
$$;
create trigger app_bind_portal_link before insert on public.app_portal_links
  for each row execute function public.app_bind_portal_link();

create function public.app_require_guest(p_token text,p_record uuid default null)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  grant_row public.app_portal_links;
  scope jsonb;
  item public.app_records;
begin
  select * into grant_row from public.app_portal_links where token_hash=p_token and expires_at>now();
  if grant_row.audience is null or (p_record is not null and grant_row.record_id<>p_record) then
    raise exception 'ACCESS: This link is missing or expired. Ask the venue for a new link.';
  end if;
  scope:=public.app_guest_audience(grant_row.record_id);
  if scope is distinct from grant_row.audience then
    raise exception 'ACCESS: This link is missing or expired. Ask the venue for a new link.';
  end if;
  select * into item from public.app_records where id=grant_row.record_id;
  return item;
end;
$$;

create function public.app_issue_guest_link(p_record uuid,p_version integer,p_hash text,p_expires timestamptz,
  p_source text default null) returns void language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  booking public.app_records;
  scope jsonb;
begin
  scope:=public.app_guest_audience(p_record);
  select * into item from public.app_records where id=p_record;
  if scope is null or item.version<>p_version then raise exception 'STALE: Refresh the item before sharing.'; end if;
  if p_source is not null then
    booking:=public.app_require_guest(p_source,item.parent_id);
    if item.kind<>'invoice' or booking.kind<>'event' or booking.id is distinct from item.parent_id or
      item.status not in ('open','overdue','paid') then raise exception 'ACCESS: This invoice is unavailable.'; end if;
  end if;
  insert into public.app_portal_links(token_hash,record_id,expires_at,audience) values(p_hash,p_record,p_expires,scope);
end;
$$;

create function public.app_guest_save(p_token text,p_row jsonb,p_resources uuid[],p_quantity integer,p_credit uuid,p_event jsonb)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare item public.app_records;
begin
  item:=public.app_require_guest(p_token,(p_row->>'id')::uuid);
  if item.customer_id is distinct from (p_row->>'customer_id')::uuid then
    raise exception 'ACCESS: This customer link is unavailable.';
  end if;
  return public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,p_event);
end;
$$;

create function public.app_guest_message(p_token text,p_record uuid,p_version integer,p_message text)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare item public.app_records;
begin
  item:=public.app_require_guest(p_token,p_record);
  if item.version<>p_version then raise exception 'STALE: Refresh this item before sending a message.'; end if;
  insert into public.app_events(record_id,type,detail) values(item.id,'guest_message',jsonb_build_object('message',p_message));
end;
$$;

create function public.app_begin_guest_payment(p_token text,p_record uuid,p_version integer,p_purpose text,p_amount integer,
  p_period text,p_target text) returns public.app_payments language plpgsql set search_path=public,pg_catalog as $$
begin
  perform public.app_require_guest(p_token,p_record);
  return public.app_begin_payment(p_record,p_version,p_purpose,p_amount,p_period,p_target);
end;
$$;

create function public.app_guest_demo_payment(p_token text,p_event_id text,p_payment uuid,p_category text,p_amount integer,
  p_currency text,p_checkout text,p_intent text,p_subscription text,p_occurred_at bigint)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare rid uuid;
begin
  select record_id into rid from public.app_payments where id=p_payment;
  if rid is null then raise exception 'ACCESS: This payment is unavailable.'; end if;
  perform public.app_require_guest(p_token,rid);
  return public.app_apply_payment(p_event_id,p_payment,p_category,p_amount,p_currency,p_checkout,p_intent,p_subscription,p_occurred_at);
end;
$$;

revoke all on function public.app_guest_generation(),public.app_guest_audience(uuid,boolean),public.app_bind_portal_link(),
  public.app_require_guest(text,uuid),public.app_issue_guest_link(uuid,integer,text,timestamptz,text),
  public.app_guest_save(text,jsonb,uuid[],integer,uuid,jsonb),public.app_guest_message(text,uuid,integer,text),
  public.app_begin_guest_payment(text,uuid,integer,text,integer,text,text),
  public.app_guest_demo_payment(text,text,uuid,text,integer,text,text,text,text,bigint) from public,anon,authenticated;
grant execute on function public.app_guest_audience(uuid,boolean),public.app_require_guest(text,uuid),
  public.app_issue_guest_link(uuid,integer,text,timestamptz,text),public.app_guest_save(text,jsonb,uuid[],integer,uuid,jsonb),
  public.app_guest_message(text,uuid,integer,text),public.app_begin_guest_payment(text,uuid,integer,text,integer,text,text),
  public.app_guest_demo_payment(text,text,uuid,text,integer,text,text,text,text,bigint) to service_role;
