-- Enforce current room structure and guest capacity through the existing ordinary save transaction.
create or replace function public.app_save_record(p_actor uuid, p_row jsonb, p_resources uuid[] default '{}',
  p_quantity integer default 1, p_credit uuid default null, p_event jsonb default '{}')
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  saved public.app_records;
  previous public.app_records;
  rid uuid := (p_row->>'id')::uuid;
  res public.app_records;
  pass public.app_records;
  begin_at timestamptz := (p_row->>'starts_at')::timestamptz;
  finish_at timestamptz := (p_row->>'ends_at')::timestamptz;
  hold timestamptz := (p_row->>'hold_until')::timestamptz;
  cap integer;
  pass_cycle integer;
  allocated_start timestamptz := begin_at;
  allocated_end timestamptz := finish_at;
  setup_minutes integer;
  cleanup_minutes integer;
  room_zone text;
  requested_rooms uuid[]:=p_resources;
  override boolean;
begin
  select * into previous from public.app_records where id = rid for update;
  if p_row->>'kind'='invoice' and p_row->>'status'='paid' and previous.status is distinct from 'paid' then
    raise exception 'PAYMENT: Record a payment to mark an invoice as paid.';
  end if;
  if previous.id is not null then
    if previous.kind='invoice' and previous.status<>'void' and p_row->>'status'='void' and not public.app_invoice_can_void(rid) then
      raise exception 'PAYMENT: Resolve open checkouts and reverse or refund received money before voiding this invoice.';
    end if;
    if previous.kind='invoice' and previous.status in ('open','overdue','paid','void') and
      (previous.amount_cents is distinct from (p_row->>'amount_cents')::integer or
       previous.customer_id is distinct from (p_row->>'customer_id')::uuid or
       previous.location_id is distinct from (p_row->>'location_id')::uuid or
       previous.parent_id is distinct from (p_row->>'parent_id')::uuid or
       previous.data->'line_items' is distinct from p_row->'data'->'line_items' or
       previous.data->'due_on' is distinct from p_row->'data'->'due_on') then
      raise exception 'PAYMENT: The issued invoice is fixed. Void it or record a separate adjustment.';
    end if;
    if previous.kind <> p_row->>'kind' or previous.version <> coalesce((p_row->>'version')::integer,0) then
      raise exception 'STALE: This record changed. Refresh it before saving.';
    end if;
    if previous.hold_until is not null and previous.hold_until <= now()
      and cardinality(p_resources) > 0 and p_row->>'status' in ('confirmed','reserved','checked_in') then
      raise exception 'HOLD_EXPIRED: The hold expired. Create a new hold before confirming.';
    end if;
  elsif coalesce((p_row->>'version')::integer,0) <> 0 then
    raise exception 'STALE: This record is no longer available.';
  end if;

  if p_row->>'kind'='event' and p_row->>'status' in ('held','proposed','accepted','confirmed','completed') then
    perform public.app_validate_venue_rooms(rid,(p_row->>'location_id')::uuid,p_resources,
      coalesce((p_row->'data'->>'guests')::integer,0));
  elsif p_row->>'kind'='event' and cardinality(p_resources)>0 then
    raise exception 'SCHEDULE: Only an active booking can reserve rooms.';
  end if;
  if p_row->>'kind'='event' and cardinality(p_resources)>0 then
    select coalesce(max((data->>'setup_minutes')::integer),0),coalesce(max((data->>'cleanup_minutes')::integer),0)
      into setup_minutes,cleanup_minutes from public.app_records where id=any(p_resources);
    select array_agg(distinct physical) into p_resources from (
      select part.value::uuid as physical
      from public.app_records room cross join lateral jsonb_array_elements_text(
        case when jsonb_typeof(room.data->'sections')='array' and jsonb_array_length(room.data->'sections')>0
          then room.data->'sections' else jsonb_build_array(room.id::text) end) part(value)
      where room.id=any(p_resources)
    ) flattened;
    select greatest(setup_minutes,coalesce(max((data->>'setup_minutes')::integer),0)),
      greatest(cleanup_minutes,coalesce(max((data->>'cleanup_minutes')::integer),0))
      into setup_minutes,cleanup_minutes from public.app_records where id=any(p_resources);
    allocated_start:=begin_at-make_interval(mins=>setup_minutes);
    allocated_end:=finish_at+make_interval(mins=>cleanup_minutes);
  end if;
  -- Lock the old and new resources in consistent order. Include released resources so a
  -- concurrent booking observes the end of a cancellation after acquiring the lock.
  perform id from public.app_records
    where id = any(p_resources) or id in (select resource_id from public.app_allocations where record_id = rid)
    order by id for update;
  if cardinality(p_resources) > 0 and
     (p_quantity < 1 or begin_at is null or finish_at is null or finish_at <= begin_at) then
    raise exception 'SCHEDULE: Enter a valid time range and quantity.';
  end if;
  if p_row->>'kind'='event' and cardinality(p_resources)>0 and
    (previous.id is null or previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at or
      previous.data->'spaces' is distinct from p_row->'data'->'spaces' or previous.status='tentative') then
    room_zone:=coalesce(nullif(p_row->'data'->>'timezone',''),'America/Los_Angeles');
    override:=p_row->'data'->>'room_override'='true' and length(nullif(trim(p_row->'data'->>'room_override_reason'),''))>0 and
      exists(select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager'));
    if coalesce(override,false)=false and exists (
      select 1 from public.app_records room where (room.id=any(requested_rooms) or room.id=any(p_resources)) and (
        (room.data->>'opens_at' is not null and (begin_at at time zone room_zone)::time < (room.data->>'opens_at')::time) or
        (room.data->>'closes_at' is not null and ((finish_at at time zone room_zone)::time > (room.data->>'closes_at')::time
          or (finish_at at time zone room_zone)::date<>(begin_at at time zone room_zone)::date)) or
        (coalesce((room.data->>'min_minutes')::integer,0)>0 and finish_at-begin_at<make_interval(mins=>(room.data->>'min_minutes')::integer)) or
        (coalesce((room.data->>'max_minutes')::integer,0)>0 and finish_at-begin_at>make_interval(mins=>(room.data->>'max_minutes')::integer)) or
        (coalesce((room.data->>'min_lead_hours')::integer,0)>0 and begin_at<now()+make_interval(hours=>(room.data->>'min_lead_hours')::integer)) or
        exists(select 1 from regexp_split_to_table(coalesce(room.data->>'blackout_dates',''),'[[:space:]]+') as off(day)
          where off.day<>'' and off.day between ((begin_at at time zone room_zone)::date)::text and ((finish_at at time zone room_zone)::date)::text)
      )
    ) then raise exception 'SCHEDULE: This time falls outside the room policy.';end if;
  end if;
  for res in select * from public.app_records where id = any(p_resources) loop
    cap := greatest(0,coalesce((res.data->>'capacity')::integer,1)-coalesce((res.data->>'unavailable')::integer,0));
    if res.id = rid or res.status in ('archived','cancelled','inactive') or
      (res.status = 'closed' and not exists (
        select 1 from public.app_allocations where record_id = rid and resource_id = res.id
          and starts_at = begin_at and ends_at = finish_at and quantity >= p_quantity
      )) then
      raise exception 'SCHEDULE: % is unavailable.', res.title;
    end if;
    if p_quantity > cap or exists (
      with occupied as (
        select greatest(a.starts_at,allocated_start) as point, a.ends_at, a.quantity
        from public.app_allocations a
        where a.resource_id = res.id and a.record_id <> rid
          and a.starts_at < allocated_end and a.ends_at > allocated_start
          and (a.expires_at is null or a.expires_at > now())
      ), points as (
        select allocated_start as point union select occupied.point from occupied
      )
      select 1 from points
      where p_quantity + (select coalesce(sum(quantity),0) from occupied
        where occupied.point <= points.point and occupied.ends_at > points.point) > cap
    ) then
      raise exception 'CAPACITY: % has no room for this time and quantity.', res.title;
    end if;
  end loop;
  if (select count(*) from public.app_records where id = any(p_resources)) <> cardinality(p_resources) then
    raise exception 'SCHEDULE: A selected resource could not be found.';
  end if;

  perform id from public.app_records where id = p_credit or id in (
    select pass_id from public.app_credit_uses where enrollment_id = rid
  ) order by id for update;
  if p_credit is not null then
    select * into pass from public.app_records where id = p_credit;
    if pass.kind is distinct from 'pass' or pass.status <> 'active'
      or pass.customer_id is distinct from (p_row->>'customer_id')::uuid or pass.customer_id is null
      or (pass.data->>'expires_on')::date < current_date then
      raise exception 'CREDIT: Select an active pass for this customer.';
    end if;
    select cycle into pass_cycle from public.app_credit_uses where enrollment_id = rid and pass_id = p_credit;
    pass_cycle := coalesce(pass_cycle,(pass.data->>'credit_cycle')::integer,0);
    if not coalesce((pass.data->>'unlimited')::boolean,false) and
      (select count(*) from public.app_credit_uses where pass_id = p_credit and cycle = pass_cycle and enrollment_id <> rid)
        >= coalesce((pass.data->>'credits')::integer,0) then
      raise exception 'CREDIT: This pass has no credits left.';
    end if;
  end if;
  if previous.kind = 'pass' and not coalesce((p_row->'data'->>'unlimited')::boolean,false)
    and (select count(*) from public.app_credit_uses where pass_id = rid and cycle = coalesce((previous.data->>'credit_cycle')::integer,0)) >
      coalesce((p_row->'data'->>'credits')::integer,0) then
    raise exception 'CREDIT: The pass has already used more credits than this new balance allows.';
  end if;
  if previous.id is not null and p_row->'data' ? 'capacity' and exists (
    with active as (
      select a.starts_at, a.ends_at, a.quantity from public.app_allocations a
      where a.resource_id = rid and a.ends_at > now() and (a.expires_at is null or a.expires_at > now())
    )
    select 1 from active origin where (select coalesce(sum(quantity),0) from active
      where starts_at <= greatest(origin.starts_at,now()) and ends_at > greatest(origin.starts_at,now())) >
      (p_row->'data'->>'capacity')::integer
  ) then
    raise exception 'CAPACITY: The new capacity is below existing reservations.';
  end if;
  if previous.id is not null and previous.kind = 'session'
    and (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at)
    and exists (select 1 from public.app_allocations where resource_id = rid and (expires_at is null or expires_at > now())) then
    raise exception 'SCHEDULE: Resolve the existing enrollments before rescheduling this class.';
  end if;
  if previous.id is not null and previous.kind = 'departure'
    and (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at)
    and exists (select 1 from public.app_allocations where resource_id = rid and (expires_at is null or expires_at > now())) then
    raise exception 'SCHEDULE: Resolve the current bookings before changing departure times.';
  end if;

  insert into public.app_records (id,kind,title,status,data,customer_id,location_id,parent_id,assignee_id,
    starts_at,ends_at,hold_until,amount_cents)
  values (rid,p_row->>'kind',p_row->>'title',p_row->>'status',coalesce(p_row->'data','{}'),
    (p_row->>'customer_id')::uuid,(p_row->>'location_id')::uuid,(p_row->>'parent_id')::uuid,
    (p_row->>'assignee_id')::uuid,begin_at,finish_at,hold,coalesce((p_row->>'amount_cents')::integer,0))
  on conflict (id) do update set title = excluded.title, status = excluded.status, data = excluded.data,
    customer_id = excluded.customer_id, location_id = excluded.location_id, parent_id = excluded.parent_id,
    assignee_id = excluded.assignee_id, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
    hold_until = excluded.hold_until, amount_cents = excluded.amount_cents,
    version = app_records.version + 1, updated_at = now()
  returning * into saved;

  delete from public.app_allocations where record_id = rid;
  insert into public.app_allocations(record_id,resource_id,starts_at,ends_at,quantity,expires_at)
    select rid, unnest(p_resources), allocated_start, allocated_end, p_quantity, hold;
  delete from public.app_credit_uses where enrollment_id = rid;
  if p_credit is not null then
    insert into public.app_credit_uses(enrollment_id, pass_id, cycle) values (rid,p_credit,pass_cycle);
  end if;
  insert into public.app_events(record_id,actor_id,type,detail)
    values (rid,p_actor,case when previous.id is null then 'created'
      when previous.status <> saved.status then 'status_changed' else 'updated' end,
      jsonb_build_object('from',previous.status,'to',saved.status) || coalesce(p_event,'{}'));
  if saved.kind='customer' and (previous.data->>'sms_consent_recorded_at' is distinct from saved.data->>'sms_consent_recorded_at' or
      previous.data->>'sms_consent_phone' is distinct from saved.data->>'sms_consent_phone') then
    insert into public.app_events(record_id,actor_id,type,detail)
      select rid,p_actor,case when saved.data->>'sms_consent_recorded_at' is null then 'sms_consent_withdrawn' else 'sms_consent_confirmed' end,
        jsonb_build_object('phone',evidence->>'sms_consent_phone','recorded_at',evidence->>'sms_consent_recorded_at',
          'source',evidence->>'sms_consent_source','purpose',evidence->>'sms_consent_purpose',
          'notice',evidence->>'sms_consent_notice','privacy_url',evidence->>'sms_consent_privacy_url')
      from (select case when saved.data->>'sms_consent_recorded_at' is null then previous.data else saved.data end as evidence) consent
      where evidence->>'sms_consent_recorded_at' is not null;
  end if;
  if p_event->>'batch' is not null and previous.id is null then
    perform 1 from public.app_import_batches where id=(p_event->>'batch')::uuid
      and owner_id=p_actor and undone_at is null for update;
    if not found then raise exception 'STALE: This import batch is unavailable.'; end if;
    insert into public.app_import_batch_records(batch_id,record_id,saved_version)
      values((p_event->>'batch')::uuid,rid,saved.version);
  end if;
  return saved;
end
$$;
