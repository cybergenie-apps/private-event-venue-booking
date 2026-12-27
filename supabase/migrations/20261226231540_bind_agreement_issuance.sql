-- Legacy invitations retain their issued terms and recipients. Their ownership
-- cannot be established, so completing them sends the booking change to review.
alter table public.app_venue_signers add column booking_customer_revision integer;

create or replace function public.app_send_venue_agreement(p_agreement uuid,p_actor uuid,p_version integer,p_digest text,p_signers jsonb)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  booking public.app_records;
  entry jsonb;
  recipient text;
begin
  select * into item from public.app_records where id=p_agreement and kind='agreement' for update;
  if item.id is null or item.version<>p_version or item.status not in ('draft','out_for_signature') then
    raise exception 'STALE: The agreement changed. Refresh and try again.';
  end if;
  if item.data ? 'document_hash' and item.data->>'document_hash' is distinct from p_digest then
    raise exception 'SCHEDULE: The terms have already been issued.';
  end if;
  select * into booking from public.app_records where id=item.parent_id and kind='event' for share;
  if booking.id is null or booking.customer_id is null or booking.customer_id is distinct from item.customer_id
    or exists(select 1 from public.app_venue_signers where agreement_id=item.id
      and booking_customer_revision is not null and booking_customer_revision<>booking.customer_revision) then
    raise exception 'STALE: The booking customer changed. Create a new agreement for the current customer.';
  end if;

  for entry in select value from jsonb_array_elements(p_signers) loop
    if exists(select 1 from public.app_venue_signers where agreement_id=item.id
      and signer_role=entry->>'role' and email is distinct from entry->>'email') then
      raise exception 'STALE: An agreement recipient changed. Create a new agreement for the current customer.';
    end if;
    insert into public.app_venue_signers(agreement_id,signer_role,email,token_hash,expires_at,booking_customer_revision)
      values(item.id,entry->>'role',entry->>'email',entry->>'hash',now()+interval '3 days',booking.customer_revision)
      on conflict (agreement_id,signer_role) do update
        set token_hash=excluded.token_hash,expires_at=excluded.expires_at,code_hash=null,code_expires=null,code_sent=null,attempts=0
        where app_venue_signers.signed_at is null and app_venue_signers.declined_at is null
      returning email into recipient;
    if found then
      insert into public.app_messages(record_id,channel,recipient,subject,body,private_message)
        values(item.id,'email',recipient,'Review and sign '||item.title,
          'Review your agreement and verify your email to sign.'||chr(10)||chr(10)||(entry->>'url'),true);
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
  select * into signer from public.app_venue_signers where token_hash=p_token;
  if signer.agreement_id is null then return 'invalid'; end if;
  select * into item from public.app_records where id=signer.agreement_id for update;
  select * into signer from public.app_venue_signers where token_hash=p_token for update;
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
  if booking.id is null or booking.status in ('cancelled','expired') or exists (
    select 1 from public.app_venue_signers where agreement_id=item.id
      and booking_customer_revision is distinct from booking.customer_revision
  ) then applied:='needs_review';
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
