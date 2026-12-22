create table public.app_agreement_documents (
  agreement_id uuid primary key references public.app_records(id),
  digest text not null,
  snapshot jsonb not null,
  issued_at timestamptz not null default now()
);
alter table public.app_agreement_documents enable row level security;
revoke all on public.app_agreement_documents from public,anon,authenticated,service_role;
grant select,insert on public.app_agreement_documents to service_role;

create function public.app_agreement_schedule(p_booking uuid) returns jsonb
language sql stable set search_path=public,pg_catalog as $$
  select jsonb_build_object('location',location_id,'timezone',coalesce(data->>'timezone','America/Los_Angeles'),
    'starts_at',starts_at,'ends_at',ends_at,'space_ids',coalesce(data->'spaces','[]'::jsonb))
    from public.app_records where id=p_booking and kind='event';
$$;

create function public.app_agreement_snapshot(p_agreement uuid) returns jsonb
language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  booking public.app_records;
  base jsonb;
  target jsonb;
  proposal jsonb;
begin
  select * into item from public.app_records where id=p_agreement;
  select * into booking from public.app_records where id=item.parent_id;
  base:=public.app_agreement_schedule(item.parent_id);
  if item.data->>'agreement_type'<>'Addendum' and booking.status='proposed' then
    proposal:=public.app_proposal_review(booking.id,booking.version);
  end if;
  target:=base;
  if item.data->>'agreement_type'='Addendum' then
    target:=base||jsonb_strip_nulls(jsonb_build_object('starts_at',item.data->'new_start',
      'ends_at',item.data->'new_end','space_ids',item.data->'new_spaces'));
  end if;
  return jsonb_build_object('title',item.title,'type',item.data->>'agreement_type','terms',item.data->>'terms',
    'summary',item.data->>'change_summary','base',base,'target',target,'proposal',proposal,
    'venue',(select title from public.app_records where id::text=target->>'location'),
    'rooms',public.app_record_labels(target->'space_ids'));
end;
$$;

revoke all on function public.app_agreement_schedule(uuid),public.app_agreement_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.app_agreement_schedule(uuid),public.app_agreement_snapshot(uuid) to service_role;

drop function public.app_send_venue_agreement(uuid,uuid,integer,text,jsonb);
create function public.app_send_venue_agreement(p_agreement uuid,p_actor uuid,p_version integer,p_signers jsonb)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  entry jsonb;
  scope jsonb;
  person public.app_records;
  document public.app_agreement_documents;
  snapshot jsonb;
  digest text;
begin
  scope:=public.app_guest_audience(p_agreement,true);
  select * into item from public.app_records where id=p_agreement and kind='agreement';
  if item.id is null or item.version<>p_version or item.status not in ('draft','out_for_signature') then
    raise exception 'STALE: The agreement changed. Refresh and try again.';
  end if;
  if scope is null then raise exception 'ACCESS: Confirm the event and customer before sending.'; end if;
  snapshot:=public.app_agreement_snapshot(item.id);
  digest:=encode(sha256(convert_to(snapshot::text,'UTF8')),'hex');
  select * into document from public.app_agreement_documents where agreement_id=item.id;
  if document.agreement_id is null then
    if exists(select 1 from public.app_venue_signers where agreement_id=item.id and signed_at is not null) then
      raise exception 'STALE: Create a new agreement for the current terms.';
    end if;
    insert into public.app_agreement_documents(agreement_id,digest,snapshot) values(item.id,digest,snapshot);
  elsif document.digest<>digest then
    raise exception 'STALE: The issued schedule or terms changed. Create a new agreement.';
  end if;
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
  update public.app_records set status='out_for_signature',data=data || jsonb_build_object('document_hash',digest,
    'document_number',coalesce(data->>'document_number',
      case when data->>'agreement_type'='Addendum' then 'ADD-' else 'AGR-' end||nextval('public.app_venue_agreement_number')::text)),
    version=version+1,updated_at=now() where id=item.id returning * into item;
  insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'agreement_sent',jsonb_build_object('digest',digest));
  return item;
end;
$$;


drop function public.app_finish_venue_signing(text,text,text,boolean);
create function public.app_finish_venue_signing(p_token text,p_proof text,p_name text,p_decline boolean,p_digest text,p_consent boolean)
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
  document public.app_agreement_documents;
  proposal jsonb;
  agreed_name text;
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
  select * into document from public.app_agreement_documents where agreement_id=item.id;
  if document.digest is distinct from p_digest or document.digest is null or
    document.snapshot->'base' is distinct from public.app_agreement_schedule(item.parent_id) then return 'stale'; end if;
  select * into booking from public.app_records where id=item.parent_id and kind='event';
  proposal:=document.snapshot->'proposal';
  if item.data->>'agreement_type'<>'Addendum' then
    if jsonb_typeof(proposal)='object' then
      if booking.status<>'proposed' or booking.version<>(proposal->>'version')::integer then return 'stale'; end if;
      if (public.app_proposal_review(booking.id,booking.version)->>'digest') is distinct from proposal->>'digest' then return 'stale'; end if;
    elsif booking.status='proposed' then return 'stale'; end if;
  end if;
  if not p_decline and not coalesce(p_consent,false) then return 'invalid'; end if;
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
      event_data:=event_data||jsonb_build_object('starts_at',document.snapshot->'target'->>'starts_at',
        'ends_at',document.snapshot->'target'->>'ends_at','spaces',document.snapshot->'target'->'space_ids');
      target:=target||jsonb_build_object('starts_at',document.snapshot->'target'->>'starts_at','ends_at',document.snapshot->'target'->>'ends_at');
    elsif booking.status='proposed' then
      target:=target||jsonb_build_object('status','accepted');
      agreed_name:=coalesce((select signed_name from public.app_venue_signers where agreement_id=item.id and signer_role='Customer'),trim(p_name));
      event_data:=event_data||jsonb_build_object('signed_name',agreed_name,'signed_at',now(),'accepted_digest',proposal->>'digest');
    end if;
    chosen_spaces:=array(select value::uuid from jsonb_array_elements_text(coalesce(event_data->'spaces','[]'::jsonb)));
    if cardinality(chosen_spaces)=0 or booking.hold_until<=now() or exists(select 1 from public.app_records where id=any(chosen_spaces) and
        (kind<>'space' or location_id is distinct from booking.location_id or status<>'active')) then applied:='needs_review';
    else
      begin
        if target->>'status' not in ('held','proposed','accepted','confirmed','completed') then
          perform public.app_validate_venue_rooms(booking.id,booking.location_id,chosen_spaces,
            coalesce((event_data->>'guests')::integer,0));
          chosen_spaces:='{}';
        end if;
        if agreed_name is not null then
          insert into public.app_proposal_acceptances(record_id,audience,reviewed_version,digest,snapshot,signed_name)
            values(booking.id,public.app_guest_audience(booking.id),booking.version,proposal->>'digest',proposal->'snapshot',agreed_name);
        end if;
        perform public.app_save_record(null,target||jsonb_build_object('data',event_data),chosen_spaces,
          p_event=>jsonb_build_object('origin','signed_agreement','agreement',item.id));
      exception when raise_exception or check_violation then
        get stacked diagnostics failure=message_text;
        if failure !~ '^(CAPACITY|SCHEDULE|HOLD_EXPIRED|STALE):' and sqlstate<>'23514' then raise; end if;
        applied:='needs_review';
      end;
    end if;
  end if;
  update public.app_records set status='signed',data=data||jsonb_build_object('application_status',applied),
    version=version+1,updated_at=now() where id=item.id;
  return 'recorded';
end;
$$;


revoke all on function public.app_finish_venue_signing(text,text,text,boolean,text,boolean) from public,anon,authenticated;
grant execute on function public.app_finish_venue_signing(text,text,text,boolean,text,boolean) to service_role;

revoke all on function public.app_send_venue_agreement(uuid,uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.app_send_venue_agreement(uuid,uuid,integer,jsonb) to service_role;

create function public.app_view_agreement(p_token text) returns jsonb
language plpgsql set search_path=public,pg_catalog as $$
declare
  invitation public.app_venue_signers;
  item public.app_records;
  document public.app_agreement_documents;
begin
  invitation:=public.app_signer_current(p_token);
  if invitation.agreement_id is null then return null; end if;
  select * into item from public.app_records where id=invitation.agreement_id;
  select * into document from public.app_agreement_documents where agreement_id=item.id;
  if document.agreement_id is null then return null; end if;
  return jsonb_build_object('title',document.snapshot->>'title','status',item.status,'terms',document.snapshot->>'terms',
    'summary',document.snapshot->>'summary','kind',document.snapshot->>'type','digest',document.digest,
    'number',item.data->>'document_number','role',invitation.signer_role,'signed',invitation.signed_name,
    'declined',invitation.declined_at is not null,'application',item.data->>'application_status',
    'proposal',case when jsonb_typeof(document.snapshot->'proposal')='object' then
      (document.snapshot->'proposal'->'snapshot')-'space_ids'-'menu_ids'-'package_id'-'venue_id' else null end,
    'schedule',jsonb_build_object('start',document.snapshot->'target'->'starts_at','end',document.snapshot->'target'->'ends_at',
      'zone',document.snapshot->'target'->'timezone','rooms',document.snapshot->'rooms','venue',document.snapshot->'venue'));
end;
$$;
revoke all on function public.app_view_agreement(text) from public,anon,authenticated;
grant execute on function public.app_view_agreement(text) to service_role;
