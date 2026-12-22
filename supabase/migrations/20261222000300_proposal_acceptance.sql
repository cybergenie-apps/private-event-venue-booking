create table public.app_proposal_acceptances (
  record_id uuid not null references public.app_records(id),
  audience jsonb not null,
  reviewed_version integer not null,
  digest text not null,
  snapshot jsonb not null,
  signed_name text not null,
  signed_at timestamptz not null default now(),
  primary key(record_id,reviewed_version)
);
alter table public.app_proposal_acceptances enable row level security;
revoke all on public.app_proposal_acceptances from public,anon,authenticated,service_role;
grant select,insert on public.app_proposal_acceptances to service_role;

create function public.app_record_labels(p_ids jsonb) returns jsonb
language sql stable set search_path=public,pg_catalog as $$
  select coalesce(jsonb_agg(coalesce(item.title,'Unavailable room or item') order by entry.ordinality),'[]'::jsonb)
  from jsonb_array_elements_text(case when jsonb_typeof(p_ids)='array' then p_ids else '[]'::jsonb end)
    with ordinality entry(value,ordinality)
  left join public.app_records item on item.id::text=entry.value;
$$;

create function public.app_proposal_review(p_record uuid,p_version integer) returns jsonb
language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  terms jsonb;
  snapshot jsonb;
begin
  select * into item from public.app_records where id=p_record and kind='event' for update;
  if item.id is null or item.version<>p_version or item.status<>'proposed' then
    raise exception 'STALE: The proposal changed. Refresh and review the current terms.';
  end if;
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into terms from jsonb_each(item.data)
    where key in ('guests','occasion','line_items','fees','tax_percent','discount','deposit','balance_due_at','contract','guest_notes','timezone');
  terms:=terms||jsonb_build_object('spaces',public.app_record_labels(item.data->'spaces'),
    'menus',public.app_record_labels(item.data->'menus'),
    'package',(select title from public.app_records where id::text=item.data->>'package'));
  snapshot:=jsonb_build_object('title',item.title,'version',item.version,'amount_cents',item.amount_cents,
    'starts_at',item.starts_at,'ends_at',item.ends_at,'hold_until',item.hold_until,'data',terms,
    'venue',(select title from public.app_records where id=item.location_id),'venue_id',item.location_id,
    'space_ids',item.data->'spaces','menu_ids',item.data->'menus','package_id',item.data->'package');
  return jsonb_build_object('version',item.version,'digest',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'snapshot',snapshot);
end;
$$;

create function public.app_validate_venue_rooms(p_record uuid,p_location uuid,p_rooms uuid[],p_guests integer)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare
  locked_sections uuid[];
  current_sections uuid[];
  room_count integer;
  guest_limit integer;
begin
  if cardinality(p_rooms)=0 or p_rooms is null then raise exception 'SCHEDULE: Choose at least one room.'; end if;
  select array_agg(part.value::uuid order by part.value::uuid) into locked_sections
    from public.app_records room cross join lateral jsonb_array_elements_text(
      case when jsonb_typeof(room.data->'sections')='array' and jsonb_array_length(room.data->'sections')>0
        then room.data->'sections' else jsonb_build_array(room.id::text) end) part(value)
    where room.id=any(p_rooms);
  perform id from public.app_records where id=any(p_rooms) or id=any(locked_sections) or
    id in(select resource_id from public.app_allocations where record_id=p_record) order by id for update;
  select count(*),coalesce(sum((data->>'guest_capacity')::integer),0)::integer into room_count,guest_limit
    from public.app_records where id=any(p_rooms) and kind='space' and status='active' and location_id=p_location;
  select array_agg(part.value::uuid order by part.value::uuid) into current_sections
    from public.app_records room cross join lateral jsonb_array_elements_text(
      case when jsonb_typeof(room.data->'sections')='array' and jsonb_array_length(room.data->'sections')>0
        then room.data->'sections' else jsonb_build_array(room.id::text) end) part(value)
    where room.id=any(p_rooms);
  if current_sections is distinct from locked_sections then raise exception 'STALE: Refresh the room selection.'; end if;
  if room_count<>cardinality(p_rooms) or p_guests>guest_limit or
    (select count(*) from public.app_records where id=any(current_sections) and kind='space' and status='active'
      and location_id=p_location)<>cardinality(current_sections) then
    raise exception 'CAPACITY: The selected rooms or physical sections cannot fit this booking.';
  end if;
end;
$$;
revoke all on function public.app_validate_venue_rooms(uuid,uuid,uuid[],integer) from public,anon,authenticated;
grant execute on function public.app_validate_venue_rooms(uuid,uuid,uuid[],integer) to service_role;

-- Use a revised booking for a new contractual party. Existing signed evidence
-- remains attached to its original event, including legacy typed acceptances.
create function public.app_protect_signed_customer() returns trigger
language plpgsql set search_path=public,pg_catalog as $$
begin
  if old.kind='event' and old.customer_id is distinct from new.customer_id and
    (old.data->>'signed_name' is not null or exists(select 1 from public.app_proposal_acceptances where record_id=old.id) or
      exists(select 1 from public.app_records agreement where agreement.parent_id=old.id and agreement.kind='agreement' and agreement.status='signed')) then
    raise exception 'SIGNATURE: Create a revised event for a different customer. The signed booking must remain with its original party.';
  end if;
  return new;
end;
$$;
create trigger app_protect_signed_customer before update on public.app_records
  for each row execute function public.app_protect_signed_customer();
revoke all on function public.app_protect_signed_customer() from public,anon,authenticated;

create function public.app_current_proposal_acceptance(p_record uuid) returns jsonb
language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  scope jsonb;
  evidence jsonb;
begin
  scope:=public.app_guest_audience(p_record);
  select * into item from public.app_records where id=p_record and kind='event';
  if scope is null or item.status not in ('accepted','confirmed','completed') then return null; end if;
  select jsonb_build_object('signed_name',signed_name,'signed_at',signed_at,'digest',digest,
    'snapshot',snapshot-'space_ids'-'menu_ids'-'package_id'-'venue_id') into evidence
    from public.app_proposal_acceptances where record_id=item.id and audience=scope
      and digest=item.data->>'accepted_digest' order by reviewed_version desc limit 1;
  return evidence;
end;
$$;
revoke all on function public.app_current_proposal_acceptance(uuid) from public,anon,authenticated;
grant execute on function public.app_current_proposal_acceptance(uuid) to service_role;

create function public.app_accept_guest_proposal(p_token text,p_record uuid,p_version integer,p_digest text,
  p_name text,p_consent boolean) returns public.app_records
language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  reviewed jsonb;
  scope jsonb;
  rooms uuid[];
begin
  item:=public.app_require_guest(p_token,p_record);
  if not coalesce(p_consent,false) or length(trim(p_name)) not between 2 and 120 then
    raise exception 'STALE: Review the proposal and confirm your agreement.';
  end if;
  if item.hold_until<=now() then raise exception 'HOLD_EXPIRED: This proposal has expired.'; end if;
  reviewed:=public.app_proposal_review(item.id,p_version);
  if reviewed->>'digest' is distinct from p_digest then
    raise exception 'STALE: The proposal changed. Refresh and review the current terms.';
  end if;
  rooms:=array(select value::uuid from jsonb_array_elements_text(coalesce(item.data->'spaces','[]'::jsonb)));
  scope:=public.app_guest_audience(item.id);
  insert into public.app_proposal_acceptances(record_id,audience,reviewed_version,digest,snapshot,signed_name)
    values(item.id,scope,p_version,p_digest,reviewed->'snapshot',trim(p_name));
  return public.app_save_record(null,to_jsonb(item)||jsonb_build_object('status','accepted','data',
    item.data||jsonb_build_object('signed_name',trim(p_name),'signed_at',now(),'accepted_digest',p_digest)),
    rooms,p_event=>jsonb_build_object('origin','guest','signature',trim(p_name),'consent',true,'digest',p_digest));
end;
$$;
revoke all on function public.app_record_labels(jsonb),public.app_proposal_review(uuid,integer),
  public.app_accept_guest_proposal(text,uuid,integer,text,text,boolean) from public,anon,authenticated;
grant execute on function public.app_record_labels(jsonb),public.app_proposal_review(uuid,integer),
  public.app_accept_guest_proposal(text,uuid,integer,text,text,boolean) to service_role;
