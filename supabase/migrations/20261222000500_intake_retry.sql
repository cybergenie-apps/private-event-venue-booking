alter table public.app_intake add column payload_hash text,
  add column acknowledgement_status text, add column retry_until timestamptz,
  add column source_bucket text;

create function public.app_retry_intake(p_key uuid,p_bucket text,p_payload_hash text,p_token_hash text)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare prior public.app_intake;
begin
  select * into prior from public.app_intake where id=p_key;
  if prior.id is null then return null; end if;
  if prior.bucket<>p_bucket or prior.payload_hash is distinct from p_payload_hash or
    prior.retry_until is null or prior.retry_until<=now() then
    raise exception 'STALE: Start a new request to submit updated details.';
  end if;
  perform public.app_require_guest(p_token_hash,prior.record_id);
  return jsonb_build_object('id',prior.record_id,'status',prior.acknowledgement_status);
end;
$$;

drop function public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz);
create function public.app_create_intake(p_key uuid,p_bucket text,p_payload_hash text,p_source text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz,p_portal_url text)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare
  prior jsonb;
  contact public.app_records;
  saved public.app_records;
  scope jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,43));
  prior:=public.app_retry_intake(p_key,p_bucket,p_payload_hash,p_token_hash);
  if prior is not null then return prior; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_bucket,42));
  if (select count(*) from public.app_intake where bucket=p_bucket and created_at>now()-interval '15 minutes')>=12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  select * into contact from public.app_records where kind='customer' and status='active'
    and lower(data->>'email')=lower(p_contact->>'email') order by created_at limit 1 for no key update;
  if contact.id is null then
    insert into public.app_records(kind,title,status,data) values('customer',p_contact->>'name','active',p_contact-'name')
      returning * into contact;
  end if;
  p_row:=p_row||jsonb_build_object('customer_id',contact.id,'data',
    coalesce(p_row->'data','{}')||jsonb_build_object('customer',contact.id));
  saved:=public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,jsonb_build_object('origin','public'));
  scope:=public.app_guest_audience(saved.id);
  insert into public.app_portal_links(token_hash,record_id,expires_at,audience)
    values(p_token_hash,saved.id,p_token_expires,scope);
  insert into public.app_intake(id,bucket,record_id,payload_hash,acknowledgement_status,retry_until,source_bucket)
    values(p_key,p_bucket,saved.id,p_payload_hash,saved.status,now()+interval '15 minutes',p_source);
  insert into public.app_messages(record_id,channel,recipient,subject,body,dedup_key,audience,portal_hash,recipient_expires_at)
    values(saved.id,'email',contact.data->>'email','Venue Booking update',
      'Your request was received.'||chr(10)||chr(10)||p_portal_url,'intake:'||p_key::text,scope,p_token_hash,now()+interval '1 day');
  return jsonb_build_object('id',saved.id,'status',saved.status);
end;
$$;
revoke all on function public.app_retry_intake(uuid,text,text,text),
  public.app_create_intake(uuid,text,text,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.app_retry_intake(uuid,text,text,text),
  public.app_create_intake(uuid,text,text,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,text) to service_role;
