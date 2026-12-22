create function public.app_contact_phone(p_phone text) returns text language sql immutable set search_path=public,pg_catalog as $$
  select case when length(digits)=10 and left(trim(p_phone),1)<>'+' then '+1'||digits
    when (length(digits)=11 and left(digits,1)='1') or (left(trim(p_phone),1)='+' and length(digits) between 8 and 15)
      then '+'||digits else '' end
  from (select regexp_replace(coalesce(p_phone,''),'[^0-9]','','g') as digits) normalized;
$$;

create function public.app_queue_guest_message(p_record uuid,p_version integer,p_fields jsonb,p_hash text default null)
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

create function public.app_signer_current(p_token text) returns public.app_venue_signers
language plpgsql set search_path=public,pg_catalog as $$
declare
  invitation public.app_venue_signers;
  scope jsonb;
  item public.app_records;
  person public.app_records;
begin
  select * into invitation from public.app_venue_signers where token_hash=p_token;
  if invitation.agreement_id is null or invitation.audience is null or invitation.expires_at<=now() then return null; end if;
  scope:=public.app_guest_audience(invitation.agreement_id,true);
  select * into invitation from public.app_venue_signers where token_hash=p_token for update;
  if invitation.audience is null or invitation.expires_at<=now() or scope is distinct from invitation.audience then return null; end if;
  select * into item from public.app_records where id=invitation.agreement_id;
  select * into person from public.app_records where id=item.customer_id;
  if item.status='void' or lower(invitation.email) is distinct from
    lower(case when invitation.signer_role='Customer' then person.data->>'email' else item.data->>'countersigner' end)
    then return null; end if;
  return invitation;
end;
$$;

create function public.app_message_current(p_message uuid) returns boolean
language plpgsql set search_path=public,pg_catalog as $$
declare
  job public.app_messages;
  invitation public.app_venue_signers;
  scope jsonb;
  person public.app_records;
begin
  select * into job from public.app_messages where id=p_message;
  if job.id is null or job.status<>'sending' or job.recipient_expires_at<=now() then return false; end if;
  if job.signer_hash is not null then
    invitation:=public.app_signer_current(job.signer_hash);
    return coalesce(invitation.agreement_id=job.record_id and invitation.email=job.recipient and
      invitation.signed_at is null and invitation.declined_at is null and
      exists(select 1 from public.app_records where id=job.record_id and status='out_for_signature') and
      (job.signing_code_hash is null or (invitation.code_hash=job.signing_code_hash and invitation.code_expires>now())),false);
  end if;
  if job.audience is null then return job.body not like '%/portal/%' and job.body not like '%/signing/%'; end if;
  scope:=public.app_guest_audience(job.record_id);
  if scope is distinct from job.audience then return false; end if;
  select * into person from public.app_records where id=(scope->>'customer')::uuid;
  return coalesce(job.recipient=case when job.channel='email' then person.data->>'email'
    else public.app_contact_phone(person.data->>'phone') end and (job.portal_hash is null or exists(
      select 1 from public.app_portal_links where token_hash=job.portal_hash and audience=scope and expires_at>now())),false);
end;
$$;

revoke all on function public.app_contact_phone(text),public.app_queue_guest_message(uuid,integer,jsonb,text),
  public.app_signer_current(text),public.app_message_current(uuid) from public,anon,authenticated;
grant execute on function public.app_contact_phone(text),public.app_queue_guest_message(uuid,integer,jsonb,text),
  public.app_signer_current(text),public.app_message_current(uuid) to service_role;

create or replace function public.app_send_venue_agreement(p_agreement uuid,p_actor uuid,p_version integer,p_digest text,p_signers jsonb)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  entry jsonb;
  scope jsonb;
  person public.app_records;
begin
  scope:=public.app_guest_audience(p_agreement,true);
  select * into item from public.app_records where id=p_agreement and kind='agreement';
  if item.id is null or item.version<>p_version or item.status not in ('draft','out_for_signature') then
    raise exception 'STALE: The agreement changed. Refresh and try again.';
  end if;
  if item.data ? 'document_hash' and item.data->>'document_hash' is distinct from p_digest then
    raise exception 'SCHEDULE: The terms have already been issued.';
  end if;
  if scope is null then raise exception 'ACCESS: Confirm the event and customer before sending.'; end if;
  if exists(select 1 from public.app_venue_signers where agreement_id=item.id and signed_at is not null
      and audience is distinct from scope) then
    raise exception 'STALE: Create a new agreement for the current customer.';
  end if;
  select * into person from public.app_records where id=item.customer_id;
  for entry in select value from jsonb_array_elements(p_signers) loop
    if entry->>'role' not in ('Customer','Venue') or lower(entry->>'email') is distinct from
      lower(case when entry->>'role'='Customer' then person.data->>'email' else item.data->>'countersigner' end) then
      raise exception 'STALE: Refresh the agreement and recipient.';
    end if;
    insert into public.app_venue_signers(agreement_id,signer_role,email,token_hash,expires_at,audience)
      values(item.id,entry->>'role',entry->>'email',entry->>'hash',now()+interval '3 days',scope)
      on conflict (agreement_id,signer_role) do update
        set email=excluded.email,audience=excluded.audience,token_hash=excluded.token_hash,expires_at=excluded.expires_at,code_hash=null,code_expires=null,code_sent=null,attempts=0
        where app_venue_signers.signed_at is null and app_venue_signers.declined_at is null;
    if found then
      insert into public.app_messages(record_id,channel,recipient,subject,body,private_message,signer_hash)
        values(item.id,'email',entry->>'email','Review and sign '||item.title,
          'Review your agreement and verify your email to sign.'||chr(10)||chr(10)||(entry->>'url'),true,entry->>'hash');
    end if;
  end loop;
  update public.app_records set status='out_for_signature',data=data || jsonb_build_object('document_hash',p_digest,
    'document_number',coalesce(data->>'document_number',
      case when data->>'agreement_type'='Addendum' then 'ADD-' else 'AGR-' end||nextval('public.app_venue_agreement_number')::text)),
    version=version+1,updated_at=now() where id=item.id returning * into item;
  insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'agreement_sent',jsonb_build_object('digest',p_digest));
  return item;
end;
$$;

create or replace function public.app_venue_signing_code(p_token text,p_proof text,p_text text)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare
  signer public.app_venue_signers;
begin
  signer:=public.app_signer_current(p_token);
  if signer.agreement_id is null or signer.expires_at<=now() or signer.signed_at is not null or signer.declined_at is not null
    or not exists(select 1 from public.app_records where id=signer.agreement_id and status='out_for_signature') then return 'unavailable'; end if;
  if signer.code_sent>now()-interval '1 minute' then return 'wait'; end if;
  update public.app_venue_signers set code_hash=p_proof,code_expires=now()+interval '10 minutes',code_sent=now(),attempts=0
    where token_hash=p_token;
  insert into public.app_messages(record_id,channel,recipient,subject,body,private_message,signer_hash,signing_code_hash)
    values(signer.agreement_id,'email',signer.email,'Agreement verification code',p_text,true,p_token,p_proof);
  return 'queued';
end;
$$;

create or replace function public.app_finish_venue_signing(p_token text,p_proof text,p_name text,p_decline boolean)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare
  signer public.app_venue_signers;
  item public.app_records;
  booking public.app_records;
  target jsonb;
  event_data jsonb;
  chosen_spaces uuid[];
  applied text:='ready';
  failure text;
begin
  signer:=public.app_signer_current(p_token);
  if signer.agreement_id is null then return 'invalid'; end if;
  select * into item from public.app_records where id=signer.agreement_id;
  if signer.agreement_id is null or signer.expires_at<=now() or signer.attempts>=5 or signer.signed_at is not null
    or signer.declined_at is not null or item.status<>'out_for_signature' or signer.code_expires is null or signer.code_expires<=now()
    or signer.code_hash is distinct from p_proof then
    update public.app_venue_signers set attempts=attempts+1 where token_hash=p_token and signed_at is null and attempts<5;
    return 'invalid';
  end if;
  if p_decline then
    update public.app_venue_signers set declined_at=now(),code_hash=null where token_hash=p_token;
    update public.app_records set status='declined',version=version+1,updated_at=now() where id=item.id;
    insert into public.app_events(record_id,type,detail) values(item.id,'agreement_declined',jsonb_build_object('role',signer.signer_role));
    return 'declined';
  end if;
  if length(trim(p_name)) not between 2 and 120 then return 'invalid'; end if;
  update public.app_venue_signers set signed_name=trim(p_name),signed_at=now(),code_hash=null where token_hash=p_token;
  insert into public.app_events(record_id,type,detail)
    values(item.id,'agreement_signed',jsonb_build_object('name',trim(p_name),'role',signer.signer_role,'digest',item.data->>'document_hash','consent',true));
  if exists (select 1 from public.app_venue_signers where agreement_id=item.id and signed_at is null) then return 'recorded'; end if;

  select * into booking from public.app_records where id=item.parent_id and kind='event' for update;
  if booking.id is null or booking.status in ('cancelled','expired') then applied:='needs_review';
  else
    target:=to_jsonb(booking);
    event_data:=booking.data;
    if item.data->>'agreement_type'='Addendum' then
      event_data:=event_data||jsonb_strip_nulls(jsonb_build_object('starts_at',item.data->>'new_start',
        'ends_at',item.data->>'new_end','spaces',item.data->'new_spaces'));
      target:=target||jsonb_strip_nulls(jsonb_build_object('starts_at',item.data->>'new_start','ends_at',item.data->>'new_end'));
    elsif booking.status='proposed' then
      target:=target||jsonb_build_object('status','accepted');
      event_data:=event_data||jsonb_build_object('signed_name',coalesce(
        (select signed_name from public.app_venue_signers where agreement_id=item.id and signer_role='Customer'),trim(p_name)),'signed_at',now());
    end if;
    chosen_spaces:=array(select value::uuid from jsonb_array_elements_text(coalesce(event_data->'spaces','[]'::jsonb)));
    if cardinality(chosen_spaces)=0 or exists(select 1 from public.app_records where id=any(chosen_spaces) and
        (kind<>'space' or location_id is distinct from booking.location_id or status<>'active')) then applied:='needs_review';
    else
      begin
        perform public.app_save_record(null,target||jsonb_build_object('data',event_data),chosen_spaces,
          p_event=>jsonb_build_object('origin','signed_agreement','agreement',item.id));
      exception when raise_exception or check_violation then
        get stacked diagnostics failure=message_text;
        if failure !~ '^(CAPACITY|SCHEDULE|HOLD_EXPIRED):' and sqlstate<>'23514' then raise; end if;
        applied:='needs_review';
      end;
    end if;
  end if;
  update public.app_records set status='signed',data=data||jsonb_build_object('application_status',applied),
    version=version+1,updated_at=now() where id=item.id;
  return 'recorded';
end;
$$;

