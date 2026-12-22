create table public.app_intake_challenges (
  id uuid primary key,
  bucket text not null,
  payload_hash text not null,
  email text not null,
  source_bucket text,
  code_hash text not null,
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  consumed_at timestamptz
);
alter table public.app_intake_challenges enable row level security;
revoke all on public.app_intake_challenges from public,anon,authenticated;
grant select,insert,update on public.app_intake_challenges to service_role;
alter table public.app_messages alter column record_id drop not null,
  add column challenge_id uuid references public.app_intake_challenges(id),
  add column challenge_code_hash text,
  add column challenge_source_bucket text,
  add constraint app_message_destination check ((record_id is null)<>(challenge_id is null));
create index app_challenge_messages_recent on public.app_messages(created_at,recipient) where challenge_id is not null;
alter table public.app_intake add column verification_proof text;

-- Contact rows created by the former public intake transaction have no proof of ownership.
update public.app_records contact set data=data||jsonb_build_object('identity_state','provisional')
  where kind='customer' and not data ? 'identity_state' and exists(
    select 1 from public.app_intake i join public.app_records request on request.id=i.record_id
      where request.customer_id=contact.id and contact.created_at=i.created_at
  );

create function public.app_request_intake_code(p_key uuid,p_bucket text,p_payload_hash text,p_source text,
  p_email text,p_code_hash text,p_body text) returns jsonb
language plpgsql set search_path=public,pg_catalog as $$
declare
  challenge public.app_intake_challenges;
  expiry timestamptz:=now()+interval '15 minutes';
begin
  perform pg_advisory_xact_lock(hashtextextended(p_key::text,43));
  perform pg_advisory_xact_lock(hashtextextended('intake-challenge-budget',43));
  select * into challenge from public.app_intake_challenges where id=p_key for update;
  if challenge.id is not null then
    if challenge.bucket<>p_bucket or challenge.payload_hash<>p_payload_hash or challenge.email<>p_email or challenge.consumed_at is not null then
      raise exception 'STALE: Start a new request to submit updated details.';
    end if;
    if challenge.issued_at>now()-interval '1 minute' then
      return jsonb_build_object('verification','required','expiresAt',challenge.expires_at);
    end if;
  end if;
  if exists(select 1 from public.app_intake where id=p_key) then
    raise exception 'STALE: This request was already submitted.';
  end if;
  if (select count(*) from public.app_messages where challenge_id is not null and created_at>now()-interval '15 minutes')>=60 or
    (select count(*) from public.app_messages where challenge_id is not null and recipient=p_email and created_at>now()-interval '15 minutes')>=3 or
    (p_source is not null and (select count(*) from public.app_messages where challenge_source_bucket=p_source and created_at>now()-interval '15 minutes')>=12) then
    raise exception 'RATE_LIMIT: Too many verification requests. Wait a few minutes or send an inquiry.';
  end if;
  insert into public.app_intake_challenges(id,bucket,payload_hash,email,source_bucket,code_hash,issued_at,expires_at)
    values(p_key,p_bucket,p_payload_hash,p_email,p_source,p_code_hash,now(),expiry)
    on conflict(id) do update set code_hash=excluded.code_hash,issued_at=excluded.issued_at,expires_at=excluded.expires_at,
      attempts=0,source_bucket=excluded.source_bucket;
  insert into public.app_messages(channel,recipient,subject,body,challenge_id,challenge_code_hash,challenge_source_bucket,private_message,recipient_expires_at)
    values('email',p_email,'Venue booking verification code',p_body,p_key,p_code_hash,p_source,true,expiry);
  return jsonb_build_object('verification','required','expiresAt',expiry);
end;
$$;

create function public.app_intake_code_valid(p_key uuid,p_bucket text,p_payload_hash text,p_email text,p_proof text)
returns boolean language plpgsql set search_path=public,pg_catalog as $$
declare challenge public.app_intake_challenges;
begin
  select * into challenge from public.app_intake_challenges where id=p_key for update;
  if challenge.id is null or challenge.bucket<>p_bucket or challenge.payload_hash<>p_payload_hash or
    challenge.email<>p_email or challenge.expires_at<=now() or challenge.consumed_at is not null or challenge.attempts>=5 then return false; end if;
  if challenge.code_hash is distinct from p_proof then
    update public.app_intake_challenges set attempts=attempts+1 where id=p_key;
    return false;
  end if;
  return true;
end;
$$;

revoke all on function public.app_request_intake_code(uuid,text,text,text,text,text,text),
  public.app_intake_code_valid(uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.app_request_intake_code(uuid,text,text,text,text,text,text),
  public.app_intake_code_valid(uuid,text,text,text,text) to service_role;

create or replace function public.app_message_current(p_message uuid) returns boolean
language plpgsql set search_path=public,pg_catalog as $$
declare
  job public.app_messages;
  invitation public.app_venue_signers;
  scope jsonb;
  person public.app_records;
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
  if job.audience is null then return job.body not like '%/portal/%' and job.body not like '%/signing/%'; end if;
  scope:=public.app_guest_audience(job.record_id);
  if scope is distinct from job.audience then return false; end if;
  select * into person from public.app_records where id=(scope->>'customer')::uuid;
  return coalesce(job.recipient=case when job.channel='email' then person.data->>'email'
    else public.app_contact_phone(person.data->>'phone') end and (job.portal_hash is null or exists(
      select 1 from public.app_portal_links where token_hash=job.portal_hash and audience=scope and expires_at>now())),false);
end;
$$;

