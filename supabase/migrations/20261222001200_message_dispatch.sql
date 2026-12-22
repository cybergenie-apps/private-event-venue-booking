alter table public.app_messages add column sms_provenance_required boolean not null default false;

create function public.app_sms_permitted(p_person uuid,p_recipient text,p_provenance boolean)
returns boolean language sql stable set search_path=public,pg_catalog as $$
  select coalesce((select data->>'sms_consent'='true' and public.app_contact_phone(data->>'phone')=p_recipient and
    not exists(select 1 from public.app_sms_opt_out where phone=p_recipient and active) and
    (not p_provenance or (data->>'sms_consent_phone'=p_recipient and data->>'sms_consent_recorded_at' is not null and
      data->>'sms_consent_source'='operator_confirmation' and data->>'sms_consent_purpose'='transactional_booking' and
      data->>'sms_consent_notice' is not null))
    from public.app_records where id=p_person and kind='customer' and status='active'),false);
$$;

create function public.app_reserve_sms(p_message uuid,p_attempts integer,p_note text)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
declare job public.app_messages;
begin
  select * into job from public.app_messages where id=p_message and channel='sms' for update;
  if job.id is null or job.status<>'sending' or job.attempts<>p_attempts then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(job.recipient,51));
  if not public.app_message_current(job.id) or
    not public.app_sms_permitted((job.audience->>'customer')::uuid,job.recipient,true) then return false; end if;
  update public.app_messages set status='unconfirmed',leased_at=null,last_error=p_note where id=job.id;
  return true;
end;
$$;

revoke all on function public.app_sms_permitted(uuid,text,boolean),public.app_reserve_sms(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.app_sms_permitted(uuid,text,boolean),public.app_reserve_sms(uuid,integer,text) to service_role;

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
  insert into public.app_messages(record_id,channel,recipient,subject,body,due_at,dedup_key,invoice_due,expected_hold,audience,portal_hash,recipient_expires_at,sms_provenance_required)
    values(item.id,p_fields->>'channel',recipient,p_fields->>'subject',p_fields->>'body',
      coalesce((p_fields->>'due_at')::timestamptz,now()),case when p_fields->>'dedup_key' is not null
        then (p_fields->>'dedup_key')||':'||encode(sha256(convert_to(scope::text,'UTF8')),'hex') end,
      (p_fields->>'invoice_due')::date,(p_fields->>'expected_hold')::timestamptz,scope,p_hash,
      coalesce((p_fields->>'due_at')::timestamptz,now())+interval '1 day',coalesce((p_fields->>'provenance_required')::boolean,false))
    on conflict(dedup_key) do nothing;
  if found and p_hash is not null then
    insert into public.app_portal_links(token_hash,record_id,expires_at,audience)
      values(p_hash,item.id,greatest(now(),coalesce((p_fields->>'due_at')::timestamptz,now()))+interval '30 days',scope);
  end if;
end;
$$;


create or replace function public.app_message_current(p_message uuid) returns boolean
language plpgsql set search_path=public,pg_catalog as $$
declare
  job public.app_messages;
  invitation public.app_venue_signers;
  scope jsonb;
  person public.app_records;
  item public.app_records;
begin
  select * into job from public.app_messages where id=p_message;
  if job.id is null or job.status<>'sending' or job.recipient_expires_at<=now() then return false; end if;
  if job.challenge_id is not null then
    return exists(select 1 from public.app_intake_challenges where id=job.challenge_id and email=job.recipient
      and code_hash=job.challenge_code_hash and expires_at>now() and consumed_at is null);
  end if;
  if job.signer_hash is not null then
    invitation:=public.app_signer_current(job.signer_hash);
    return coalesce(invitation.agreement_id=job.record_id and invitation.email=job.recipient and
      invitation.signed_at is null and invitation.declined_at is null and
      exists(select 1 from public.app_records where id=job.record_id and status='out_for_signature') and
      (job.signing_code_hash is null or (invitation.code_hash=job.signing_code_hash and invitation.code_expires>now())),false);
  end if;
  if job.audience is null then return job.channel='email' and job.body not like '%/portal/%' and job.body not like '%/signing/%'; end if;
  scope:=public.app_guest_audience(job.record_id);
  if scope is distinct from job.audience then return false; end if;
  select * into person from public.app_records where id=(scope->>'customer')::uuid;
  select * into item from public.app_records where id=job.record_id;
  if job.expected_hold is not null and (item.status<>'held' or item.hold_until is distinct from job.expected_hold or
    item.hold_until<=now()) then return false; end if;
  if job.invoice_due is not null and (item.status not in ('open','overdue') or item.data->>'due_on' is distinct from job.invoice_due::text or
    item.data->>'send_reminders' is distinct from 'true' or item.data->>'payment_status'='needs_review' or
    coalesce((item.data->>'paid_cents')::integer,0)>=item.amount_cents or not public.app_invoice_checkout_ready(item.id)) then return false; end if;
  if job.channel='sms' and not public.app_sms_permitted(person.id,job.recipient,job.sms_provenance_required or job.portal_hash is not null)
    then return false; end if;
  return coalesce(job.recipient=case when job.channel='email' then person.data->>'email'
    else public.app_contact_phone(person.data->>'phone') end and (job.portal_hash is null or exists(
      select 1 from public.app_portal_links where token_hash=job.portal_hash and audience=scope and expires_at>now())),false);
end;
$$;


create or replace function public.app_apply_twilio_sms_consent(
  p_phone text, p_message_sid text, p_active boolean, p_occurred_at timestamptz
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_active is null or (not p_active and p_occurred_at is null) then
    raise exception 'A Twilio opt-in requires a verified receive time.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone,51));
  insert into public.app_provider_events (provider, id, category)
    values ('twilio_sms_consent', p_message_sid, case when p_active then 'stop' else 'start' end)
    on conflict (provider, id) do nothing;
  if not found then
    return;
  end if;

  -- Keep the last state so a delayed callback cannot reverse a later decision.
  -- Twilio's receive times have second precision. STOP wins a tie.
  insert into public.app_sms_opt_out (phone, active, recorded_at)
    values (p_phone, p_active, coalesce(p_occurred_at, clock_timestamp()))
    on conflict (phone) do update
      set active = excluded.active, recorded_at = excluded.recorded_at
      where excluded.recorded_at > app_sms_opt_out.recorded_at
         or (excluded.recorded_at = app_sms_opt_out.recorded_at and excluded.active);
end;
$$;
