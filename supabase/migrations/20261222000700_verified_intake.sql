drop function public.app_create_intake(uuid,text,text,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,text);
drop function public.app_retry_intake(uuid,text,text,text);
create function public.app_retry_intake(p_key uuid,p_bucket text,p_payload_hash text,p_token_hash text,p_proof text)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare prior public.app_intake;
begin
  select * into prior from public.app_intake where id=p_key;
  if prior.id is null then return null; end if;
  if prior.bucket<>p_bucket or prior.payload_hash is distinct from p_payload_hash or
    prior.verification_proof is distinct from p_proof or prior.retry_until is null or prior.retry_until<=now() then
    raise exception 'STALE: Start a new request to submit updated details.';
  end if;
  perform public.app_require_guest(p_token_hash,prior.record_id);
  return jsonb_build_object('id',prior.record_id,'status',prior.acknowledgement_status);
end;
$$;

create function public.app_create_intake(p_key uuid,p_bucket text,p_payload_hash text,p_source text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz,p_portal_url text,
  p_proof text,p_offer uuid,p_offer_version integer,p_room_version integer default null,p_venue_version integer default null)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare
  prior jsonb;
  contact public.app_records;
  saved public.app_records;
  offer public.app_records;
  scope jsonb;
  package_request boolean:=p_row->>'kind'='event';
  started timestamptz:=(p_row->>'starts_at')::timestamptz;
  venue uuid:=(p_row->>'location_id')::uuid;
  identity_data jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,43));
  prior:=public.app_retry_intake(p_key,p_bucket,p_payload_hash,p_token_hash,p_proof);
  if prior is not null then return prior; end if;
  perform pg_advisory_xact_lock(hashtextextended('intake-write-budget',43));
  if (select count(*) from public.app_intake where bucket=p_bucket and created_at>now()-interval '15 minutes')>=12 or
    (select count(*) from public.app_intake where created_at>now()-interval '15 minutes')>=120 or
    (p_source is not null and (select count(*) from public.app_intake where source_bucket=p_source and created_at>now()-interval '15 minutes')>=30) then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  if started<=now() then raise exception 'SCHEDULE: Choose a future date for your event.'; end if;
  if package_request then
    if not public.app_intake_code_valid(p_key,p_bucket,p_payload_hash,p_contact->>'email',p_proof) then
      return jsonb_build_object('verification','invalid');
    end if;
    select * into offer from public.app_records where id=p_offer and kind='package' and status='active' and data->>'public'='true'
      for no key update;
    if offer.id is null or offer.version<>p_offer_version or offer.location_id is distinct from venue or
      p_row->'data'->>'package' is distinct from p_offer::text or p_row->>'status'<>'proposed' or
      started is null or (p_row->>'ends_at')::timestamptz is null or cardinality(p_resources)<>1 or
      p_resources[1] is distinct from (offer.data->>'space')::uuid or
      coalesce((p_row->'data'->>'guests')::integer,0)>coalesce((offer.data->>'guest_capacity')::integer,0) then
      raise exception 'STALE: This package changed. Refresh and review the options.';
    end if;
    if (select count(*) from public.app_intake i join public.app_records r on r.id=i.record_id
        where r.kind='event' and r.status in ('held','proposed','accepted') and r.hold_until>now())>=24 or
      (select count(*) from public.app_intake i join public.app_records r on r.id=i.record_id
        where r.kind='event' and r.status in ('held','proposed','accepted') and r.hold_until>now() and r.location_id=venue)>=12 or
      (select count(*) from public.app_intake i join public.app_records r on r.id=i.record_id
        where r.kind='event' and r.status in ('held','proposed','accepted') and r.hold_until>now() and i.bucket=p_bucket)>=2 then
      raise exception 'RATE_LIMIT: Online holds are currently limited. Send an inquiry to the venue.';
    end if;
    p_row:=p_row||jsonb_build_object('hold_until',now()+interval '24 hours');
    select * into contact from public.app_records where kind='customer' and status='active'
      and lower(data->>'email')=p_contact->>'email'
      and data->>'identity_state' in ('verified','staff_confirmed')
      and lower(data->>'identity_email')=p_contact->>'email' and (location_id is null or location_id=venue)
      order by (location_id=venue) desc nulls last,created_at limit 1 for no key update;
  elsif p_row->>'kind'<>'inquiry' or p_offer is not null or p_proof is not null or cardinality(p_resources)>0 then
    raise exception 'STALE: Choose an available request type.';
  end if;
  if contact.id is null then
    identity_data:=case when package_request then jsonb_build_object('identity_state','verified',
      'identity_email',p_contact->>'email','identity_verified_at',now(),'identity_source','email_code')
      else jsonb_build_object('identity_state','provisional') end;
    insert into public.app_records(kind,title,status,data,location_id)
      values('customer',p_contact->>'name','active',
        jsonb_build_object('email',p_contact->>'email','phone',p_contact->>'phone','sms_consent',false,'location',venue)||identity_data,venue)
      returning * into contact;
  end if;
  if not package_request and jsonb_typeof(p_row->'data'->'requested_spaces')='array' and jsonb_array_length(p_row->'data'->'requested_spaces')>0 then
    if jsonb_array_length(p_row->'data'->'requested_spaces')<>1 then raise exception 'SCHEDULE: Choose a published room.'; end if;
    perform id from public.app_records where id=(p_row->'data'->'requested_spaces'->>0)::uuid
      and kind='space' and status='active' and location_id=venue and data->>'public'='true'
      and (data->>'guest_capacity')::integer>=coalesce((p_row->'data'->>'guests')::integer,0) for no key update;
    if not found then raise exception 'SCHEDULE: This room is no longer available for your group.'; end if;
  end if;
  p_row:=p_row||jsonb_build_object('customer_id',contact.id,'data',
    coalesce(p_row->'data','{}')||jsonb_build_object('customer',contact.id));
  saved:=public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,jsonb_build_object('origin','public','submitted_contact',p_contact));
  if package_request then
    perform id from public.app_records where id=p_resources[1] and version=p_room_version;
    if not found then raise exception 'STALE: This package changed. Refresh and review the options.'; end if;
    perform id from public.app_records where id=venue and kind='location' and status='active' and version=p_venue_version for share;
    if not found then raise exception 'STALE: This package changed. Refresh and review the options.'; end if;
  end if;
  scope:=public.app_guest_audience(saved.id);
  insert into public.app_portal_links(token_hash,record_id,expires_at,audience)
    values(p_token_hash,saved.id,p_token_expires,scope);
  insert into public.app_intake(id,bucket,record_id,payload_hash,acknowledgement_status,retry_until,source_bucket,verification_proof)
    values(p_key,p_bucket,saved.id,p_payload_hash,saved.status,now()+interval '15 minutes',p_source,p_proof);
  if package_request then update public.app_intake_challenges set consumed_at=now() where id=p_key; end if;
  insert into public.app_messages(record_id,channel,recipient,subject,body,dedup_key,audience,portal_hash,recipient_expires_at)
    values(saved.id,'email',contact.data->>'email','Venue Booking update',
      'Your request was received.'||chr(10)||chr(10)||p_portal_url,'intake:'||p_key::text,scope,p_token_hash,now()+interval '1 day');
  return jsonb_build_object('id',saved.id,'status',saved.status);
end;
$$;
revoke all on function public.app_retry_intake(uuid,text,text,text,text),
  public.app_create_intake(uuid,text,text,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,text,text,uuid,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.app_retry_intake(uuid,text,text,text,text),
  public.app_create_intake(uuid,text,text,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,text,text,uuid,integer,integer,integer) to service_role;

create or replace function public.app_guest_audience(p_record uuid,p_signing boolean default false)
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
  if contact.id is null or (item.kind<>'inquiry' and contact.data->>'identity_state'='provisional') then return null; end if;
  return jsonb_build_object('record',item.id,'generation',item.guest_generation,
    'customer',contact.id,'contact_generation',contact.guest_generation,
    'event',booking.id,'event_generation',booking.guest_generation);
end;
$$;


create or replace function public.app_queue_guest_message(p_record uuid,p_version integer,p_fields jsonb,p_hash text default null)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  person public.app_records;
  scope jsonb;
  recipient text;
begin
  scope:=public.app_guest_audience(p_record);
  select * into item from public.app_records where id=p_record;
  select * into person from public.app_records where id=item.customer_id;
  recipient:=case when p_fields->>'channel'='email' then person.data->>'email'
    else public.app_contact_phone(person.data->>'phone') end;
  if scope is null or item.version<>p_version or recipient is null or recipient='' or recipient<>p_fields->>'recipient' then
    raise exception 'STALE: Refresh the customer and try again.';
  end if;
  if p_fields->>'channel'='sms' and (person.data->>'sms_consent' is distinct from 'true' or
    exists(select 1 from public.app_sms_opt_out where phone=recipient and active) or
    ((p_hash is not null or p_fields->>'provenance_required'='true') and (
      person.data->>'sms_consent_phone' is distinct from recipient or person.data->>'sms_consent_recorded_at' is null or
      person.data->>'sms_consent_source' is distinct from 'operator_confirmation' or
      person.data->>'sms_consent_purpose' is distinct from 'transactional_booking' or person.data->>'sms_consent_notice' is null))) then
    raise exception 'CONSENT: Confirm consent for this mobile number in the contact record.';
  end if;
  insert into public.app_messages(record_id,channel,recipient,subject,body,due_at,dedup_key,invoice_due,expected_hold,audience,portal_hash,recipient_expires_at)
    values(item.id,p_fields->>'channel',recipient,p_fields->>'subject',p_fields->>'body',
      coalesce((p_fields->>'due_at')::timestamptz,now()),case when p_fields->>'dedup_key' is not null
        then (p_fields->>'dedup_key')||':'||encode(sha256(convert_to(scope::text,'UTF8')),'hex') end,
      (p_fields->>'invoice_due')::date,(p_fields->>'expected_hold')::timestamptz,scope,p_hash,
      coalesce((p_fields->>'due_at')::timestamptz,now())+interval '1 day')
    on conflict(dedup_key) do nothing;
  if found and p_hash is not null then
    insert into public.app_portal_links(token_hash,record_id,expires_at,audience)
      values(p_hash,item.id,greatest(now(),coalesce((p_fields->>'due_at')::timestamptz,now()))+interval '30 days',scope);
  end if;
end;
$$;
