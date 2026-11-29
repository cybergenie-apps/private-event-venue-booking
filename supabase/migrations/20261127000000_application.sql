create table public.app_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  role text not null check (role in ('owner','manager','staff','vendor','customer')),
  location_id uuid,
  customer_id uuid,
  active boolean not null default true
);

create table public.app_records (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind ~ '^[a-z][a-z_]{1,39}$'),
  title text not null check (length(title) between 1 and 180),
  status text not null check (status ~ '^[a-z][a-z_]{1,39}$'),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 32000),
  customer_id uuid references public.app_records(id),
  location_id uuid references public.app_records(id),
  parent_id uuid references public.app_records(id),
  assignee_id uuid references public.app_profiles(id),
  starts_at timestamptz,
  ends_at timestamptz,
  hold_until timestamptz,
  amount_cents integer not null default 0 check (amount_cents >= 0),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at is null or starts_at is not null and ends_at > starts_at)
);
alter table public.app_profiles add foreign key (location_id) references public.app_records(id);
alter table public.app_profiles add foreign key (customer_id) references public.app_records(id);
create index app_records_kind on public.app_records(kind, starts_at, created_at desc);
create index app_records_customer on public.app_records(customer_id);
create index app_records_parent on public.app_records(parent_id);
create index app_records_assignee on public.app_records(assignee_id);

create table public.app_events (
  id bigint generated always as identity primary key,
  record_id uuid not null references public.app_records(id) on delete cascade,
  actor_id uuid references public.app_profiles(id) on delete set null,
  type text not null,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index app_events_recent on public.app_events(record_id, created_at desc);

create table public.app_allocations (
  record_id uuid references public.app_records(id) on delete cascade,
  resource_id uuid references public.app_records(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  quantity integer not null check (quantity > 0),
  expires_at timestamptz,
  primary key (record_id, resource_id),
  check (record_id <> resource_id and ends_at > starts_at)
);
create index app_allocations_lookup on public.app_allocations(resource_id, starts_at, ends_at);

create table public.app_credit_uses (
  enrollment_id uuid primary key references public.app_records(id) on delete cascade,
  pass_id uuid not null references public.app_records(id),
  cycle integer not null default 0 check (cycle >= 0)
);
create index app_credit_uses_pass on public.app_credit_uses(pass_id,cycle);

create table public.app_portal_links (
  token_hash text primary key,
  record_id uuid not null references public.app_records(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table public.app_calendar_feeds (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.app_profiles(id) on delete cascade,
  venue_id uuid not null references public.app_records(id) on delete cascade,
  room_id uuid references public.app_records(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null default now() + interval '365 days',
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index app_calendar_feeds_owner on public.app_calendar_feeds(owner_id) where revoked_at is null;
alter table public.app_calendar_feeds enable row level security;
revoke all on public.app_calendar_feeds from anon,authenticated;
grant select,insert,update,delete on public.app_calendar_feeds to service_role;

create table public.app_intake (
  id uuid primary key,
  bucket text not null,
  record_id uuid not null references public.app_records(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index app_intake_bucket on public.app_intake(bucket, created_at);

create table public.app_files (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id) on delete cascade,
  path text not null unique,
  filename text not null,
  mime text not null,
  created_at timestamptz not null default now()
);

create table public.app_payments (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id),
  purpose text not null check (purpose in ('deposit','balance','invoice','booking','membership','class')),
  amount integer not null check (amount > 0),
  currency text not null check (currency = 'usd'),
  status text not null default 'open' check (status in ('open','paid','void','issue','refunded')),
  target_status text,
  period text check (period in ('month','year')),
  tender text not null default 'stripe' check (tender in ('stripe','cash','check','bank','other')),
  reference text,
  recorded_by uuid references public.app_profiles(id),
  provider_checkout text unique,
  provider_intent text,
  provider_subscription text,
  checkout_url text,
  refunded integer not null default 0 check (refunded >= 0 and refunded <= amount),
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index app_payments_open on public.app_payments(record_id, purpose) where status = 'open';
create index app_payments_record on public.app_payments(record_id, created_at desc);
create index app_payments_intent on public.app_payments(provider_intent);

create table public.app_provider_events (
  provider text not null,
  id text not null,
  category text not null,
  created_at timestamptz not null default now(),
  primary key (provider,id)
);

create table public.app_messages (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null references public.app_records(id),
  channel text not null check (channel in ('email','sms')),
  recipient text not null,
  subject text not null,
  body text not null check (length(body) between 1 and 4000),
  status text not null default 'queued' check (status in ('queued','sending','unconfirmed','sent','delivered','retry','failed','suppressed','simulated','received')),
  due_at timestamptz not null default now(),
  leased_at timestamptz,
  provider_id text,
  last_error text,
  dedup_key text unique,
  invoice_due date,
  expected_hold timestamptz,
  private_message boolean not null default false,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
create index app_messages_due on public.app_messages(status,due_at);
create index app_messages_recent on public.app_messages(record_id, created_at desc);
create index app_messages_provider on public.app_messages(provider_id);
create table public.app_sms_opt_out (
  phone text primary key,
  recorded_at timestamptz not null default now()
);

alter table public.app_profiles enable row level security;
alter table public.app_records enable row level security;
alter table public.app_events enable row level security;
alter table public.app_allocations enable row level security;
alter table public.app_credit_uses enable row level security;
alter table public.app_portal_links enable row level security;
alter table public.app_intake enable row level security;
alter table public.app_files enable row level security;
alter table public.app_payments enable row level security;
alter table public.app_provider_events enable row level security;
alter table public.app_messages enable row level security;
alter table public.app_sms_opt_out enable row level security;

revoke all on public.app_profiles, public.app_records, public.app_events, public.app_allocations,
  public.app_credit_uses, public.app_portal_links, public.app_intake, public.app_files, public.app_payments,
  public.app_provider_events, public.app_messages, public.app_sms_opt_out from anon, authenticated;
grant select on public.app_profiles, public.app_records to authenticated;
grant all on public.app_profiles, public.app_records, public.app_events, public.app_allocations,
  public.app_credit_uses, public.app_portal_links, public.app_intake, public.app_files, public.app_payments,
  public.app_provider_events, public.app_messages, public.app_sms_opt_out to service_role;
grant usage, select on sequence public.app_events_id_seq to service_role;
create policy own_profile on public.app_profiles for select to authenticated using (id = (select auth.uid()));
-- Visitors and vendors use filtered server views so internal JSON fields remain private.
create policy staff_records on public.app_records for select to authenticated using (exists (
  select 1 from public.app_profiles p where p.id = (select auth.uid()) and p.active and (
    p.role in ('owner','manager') or p.role = 'staff' and
    (p.location_id is null or p.location_id = app_records.location_id)
  )
));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('app-files', 'app-files', false, 5242880, array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do nothing;

create table public.app_import_maps (
  owner_id uuid not null references public.app_profiles(id) on delete cascade,
  kind text not null,
  name text not null check(length(name) between 1 and 80),
  columns jsonb not null check(jsonb_typeof(columns)='object'),
  primary key(owner_id,kind,name)
);
create table public.app_import_batches (
  id uuid primary key,
  owner_id uuid not null references public.app_profiles(id) on delete cascade,
  kind text not null,
  digest text not null check(digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  undone_at timestamptz
);
create table public.app_import_batch_records (
  batch_id uuid not null references public.app_import_batches(id) on delete cascade,
  record_id uuid not null,
  saved_version integer not null,
  saved_at timestamptz not null default now(),
  undo_status text check(undo_status in ('removed','kept')),
  primary key(batch_id,record_id)
);
alter table public.app_import_maps enable row level security;
alter table public.app_import_batches enable row level security;
alter table public.app_import_batch_records enable row level security;
revoke all on public.app_import_maps,public.app_import_batches,public.app_import_batch_records from anon,authenticated;
grant select,insert,update on public.app_import_maps,public.app_import_batches,public.app_import_batch_records to service_role;

create function public.app_save_record(p_actor uuid, p_row jsonb, p_resources uuid[] default '{}',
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
  if previous.id is not null then
    if previous.kind='invoice' and previous.status in ('open','overdue','paid') and
      (previous.amount_cents is distinct from (p_row->>'amount_cents')::integer or
       previous.customer_id is distinct from (p_row->>'customer_id')::uuid or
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

create function public.app_create_intake(p_key uuid,p_bucket text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz)
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  found_record public.app_records;
  contact public.app_records;
  saved public.app_records;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_bucket,42));
  select r.* into found_record from public.app_records r join public.app_intake i on r.id = i.record_id
    where i.id = p_key and i.bucket = p_bucket;
  if found_record.id is not null then return found_record; end if;
  if (select count(*) from public.app_intake where bucket = p_bucket and created_at > now() - interval '15 min') >= 12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  if p_contact->>'email' is not null then
    select * into contact from public.app_records where kind = 'customer'
      and lower(data->>'email') = lower(p_contact->>'email') order by created_at limit 1;
  end if;
  if contact.id is null and p_contact->>'name' is not null then
    insert into public.app_records(kind,title,status,data) values
      ('customer',p_contact->>'name','active',p_contact - 'name') returning * into contact;
  end if;
  if contact.id is not null then
    p_row := p_row || jsonb_build_object('customer_id',contact.id,
      'data',coalesce(p_row->'data','{}') || jsonb_build_object('customer',contact.id));
  end if;
  saved := public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,
    jsonb_build_object('origin','public'));
  insert into public.app_portal_links(token_hash,record_id,expires_at)
    values (p_token_hash,saved.id,p_token_expires);
  insert into public.app_intake(id,bucket,record_id) values (p_key,p_bucket,saved.id);
  return saved;
end
$$;

create function public.app_begin_payment(p_record uuid,p_version integer,p_purpose text,p_amount integer,
  p_period text,p_target text) returns public.app_payments
language plpgsql set search_path = public, pg_catalog as $$
declare
  row_data public.app_records;
  result public.app_payments;
begin
  select * into row_data from public.app_records where id = p_record for update;
  if row_data.id is null or row_data.version <> p_version or row_data.status in ('cancelled','archived','refunded','void','declined','ended')
    or row_data.hold_until <= now() then
    raise exception 'PAYMENT: The record changed or its hold expired. Refresh it before collecting payment.';
  end if;
  select * into result from public.app_payments
    where record_id = p_record and purpose = p_purpose and status = 'open' for update;
  if result.id is not null then
    if result.amount <> p_amount then
      raise exception 'PAYMENT: A checkout for an earlier amount is still open. Resolve it before charging again.';
    end if;
    return result;
  end if;
  if exists (select 1 from public.app_payments where record_id = p_record and purpose = p_purpose and status = 'issue') then
    raise exception 'PAYMENT: This charge has already been collected or needs reconciliation.';
  end if;
  insert into public.app_payments (record_id,purpose,amount,currency,period,target_status)
    values (p_record,p_purpose,p_amount,'usd',p_period,p_target) returning * into result;
  return result;
end
$$;

create function public.app_apply_payment(p_event_id text,p_payment uuid,p_category text,p_amount integer,
  p_currency text,p_checkout text,p_intent text,p_subscription text,p_occurred_at bigint default 0)
returns text language plpgsql set search_path = public, pg_catalog as $$
declare
  pay public.app_payments;
  item public.app_records;
  state text;
  paid_total integer;
begin
  insert into public.app_provider_events(provider,id,category) values ('stripe',p_event_id,p_category)
    on conflict do nothing;
  if not found then return 'duplicate'; end if;
  select * into pay from public.app_payments where id = p_payment;
  if pay.id is null or pay.tender <> 'stripe' then return 'unlinked'; end if;
  -- Payment creation follows the same record-then-payment lock order.
  select * into item from public.app_records where id = pay.record_id for update;
  select * into pay from public.app_payments where id = p_payment for update;
  if p_category = 'refund' then
    if pay.paid_at is null or p_amount < pay.refunded or p_amount > pay.amount then return 'unmatched'; end if;
    update public.app_payments set refunded = p_amount,
      status = case when p_amount = amount then 'refunded' else status end where id = pay.id;
    select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
      where record_id = item.id and status in ('paid','refunded');
    update public.app_records set data = data || jsonb_build_object('paid_cents',paid_total,
      'payment_status',case when paid_total = 0 then 'refunded' else 'partial' end),
      version=version+1,updated_at=now() where id=item.id;
    insert into public.app_events(record_id,type,detail) values
      (item.id,'payment_refunded',jsonb_build_object('amount',p_amount,'payment',pay.id));
    return 'refunded';
  end if;

  if p_category in ('renewal','renewal_failed','subscription_ended') then
    if pay.period is null or pay.provider_subscription is null
      or pay.provider_subscription is distinct from p_subscription then return 'unmatched'; end if;
    state := case when p_category = 'renewal' then 'active'
      when p_category = 'subscription_ended' then 'ended' else 'overdue' end;
    if item.status not in ('cancelled','archived','ended') and
      p_occurred_at >= coalesce((item.data->>'last_billing_timestamp')::bigint,0) then
      update public.app_records set status=case when status = 'paused' and state <> 'ended' then status else state end, data=data ||
        jsonb_build_object('payment_status',case when p_category = 'renewal' then 'paid'
          when p_category = 'subscription_ended' then 'ended' else 'failed' end,
          'credit_cycle',coalesce((data->>'credit_cycle')::integer,0)+case when p_category = 'renewal' then 1 else 0 end,
          'last_billing_amount',p_amount,'last_billing_at',now(),'last_billing_timestamp',p_occurred_at),
        version=version+1,updated_at=now() where id=item.id;
    end if;
    insert into public.app_events (record_id,type,detail)
      values (item.id,p_category,jsonb_build_object('amount',p_amount,'payment',pay.id));
    return state;
  end if;
  if pay.status <> 'open' then return 'already_processed'; end if;
  if pay.provider_checkout is not null and pay.provider_checkout is distinct from p_checkout then return 'unmatched'; end if;
  if p_category = 'expired' then
    update public.app_payments set status='void' where id=pay.id;
    return 'void';
  end if;
  if p_category <> 'paid' then return 'ignored'; end if;
  perform id from public.app_records where id in (
    select resource_id from public.app_allocations where record_id = item.id
  ) order by id for update;
  if p_amount is distinct from pay.amount or p_currency is distinct from pay.currency or
    item.status in ('cancelled','archived','expired','refunded','void','declined','ended') or item.hold_until <= clock_timestamp() then
    update public.app_payments set status='issue',provider_intent=p_intent,
      provider_subscription=p_subscription,paid_at=now() where id=pay.id;
    update public.app_records set data = data || jsonb_build_object('payment_status','needs_review'),
      version=version+1,updated_at=now() where id=item.id;
    insert into public.app_events (record_id,type,detail)
      values (item.id,'payment_needs_review',jsonb_build_object('payment',pay.id,'received',p_amount));
    return 'needs_review';
  end if;
  update public.app_payments set status='paid',provider_intent=p_intent,provider_subscription=p_subscription,
    paid_at=now() where id=pay.id;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id = item.id and status='paid';
  update public.app_records set
    status=coalesce(pay.target_status,status),
    hold_until=case when pay.target_status in ('confirmed','reserved') then null else hold_until end,
    data=data || jsonb_build_object('paid_cents',paid_total,
      'payment_status',case when paid_total >= greatest(item.amount_cents,p_amount) then 'paid' else 'partial' end),
    version=version+1,updated_at=now() where id=item.id;
  if pay.target_status in ('confirmed','reserved') then
    update public.app_allocations set expires_at = null where record_id=item.id;
  end if;
  insert into public.app_events (record_id,type,detail)
    values (item.id,'payment_received',jsonb_build_object('amount',p_amount,'payment',pay.id));
  return 'paid';
end
$$;

create function public.app_claim_messages(p_limit integer default 20) returns setof public.app_messages
language sql set search_path = public, pg_catalog as $$
  update public.app_messages set status='sending', leased_at=now(), attempts=attempts+1
    where id in (select id from public.app_messages where attempts < 5 and due_at <= now() and
      (status in ('queued','retry') or status='sending' and leased_at < now()-interval '10 minutes')
      order by due_at limit least(greatest(p_limit,1),40) for update skip locked)
    returning *
$$;

revoke all on function public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),
  public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz),
  public.app_begin_payment(uuid,integer,text,integer,text,text),
  public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint),
  public.app_claim_messages(integer) from public, anon, authenticated;
grant execute on function public.app_save_record(uuid,jsonb,uuid[],integer,uuid,jsonb),
  public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz),
  public.app_begin_payment(uuid,integer,text,integer,text,text),
  public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint),
  public.app_claim_messages(integer) to service_role;

create table public.app_event_task_templates (
  event_id uuid not null references public.app_records(id) on delete cascade,
  template_id uuid not null references public.app_records(id) on delete cascade,
  applied_at timestamptz not null default now(),
  primary key (event_id, template_id)
);
alter table public.app_event_task_templates enable row level security;
revoke all on public.app_event_task_templates from public, anon, authenticated;
grant all on public.app_event_task_templates to service_role;

create function public.app_apply_event_task_template(
  p_actor uuid, p_event_id uuid, p_template_id uuid, p_version integer
) returns integer language plpgsql set search_path = public, pg_catalog as $$
declare
  actor public.app_profiles;
  event_record public.app_records;
  template public.app_records;
  event_zone text;
  due_at timestamptz;
  task_title text;
  inserted integer := 0;
begin
  select * into actor from public.app_profiles where id = p_actor and active;
  select * into event_record from public.app_records where id = p_event_id and kind = 'event' for update;
  select * into template from public.app_records where id = p_template_id and kind = 'task_template' for share;

  if actor.id is null or actor.role not in ('owner', 'manager', 'staff')
    or event_record.id is null or template.id is null
    or (actor.role = 'staff' and actor.location_id is not null and
      (actor.location_id is distinct from event_record.location_id or actor.location_id is distinct from template.location_id))
    or (template.location_id is not null and template.location_id is distinct from event_record.location_id) then
    raise exception 'SCHEDULE: Choose a task template available for this event.';
  end if;

  if exists (select 1 from public.app_event_task_templates
    where event_id = p_event_id and template_id = p_template_id) then
    return 0;
  end if;
  if event_record.version <> p_version then
    raise exception 'STALE: This event changed. Reopen it before applying the template.';
  end if;
  if template.status <> 'active' or event_record.status not in ('draft', 'held', 'proposed', 'accepted', 'confirmed')
    or event_record.starts_at is null or event_record.starts_at <= now() then
    raise exception 'SCHEDULE: Choose an active template and an upcoming event with a start time.';
  end if;

  event_zone := coalesce(nullif(event_record.data->>'timezone', ''), 'UTC');
  due_at := ((event_record.starts_at at time zone event_zone)
    - make_interval(days => (template.data->>'days_before')::integer)) at time zone event_zone;

  for task_title in select title from regexp_split_to_table(template.data->>'tasks', chr(10)) as title loop
    perform public.app_save_record(p_actor, jsonb_build_object(
      'id', gen_random_uuid(), 'kind', 'task', 'title', task_title, 'status', 'open', 'version', 0,
      'parent_id', p_event_id, 'location_id', event_record.location_id, 'starts_at', due_at,
      'data', jsonb_build_object('event', p_event_id, 'location', event_record.location_id,
        'priority', 'Normal', 'starts_at', due_at, 'timezone', event_zone)
    ), p_event => jsonb_build_object('origin', 'event_task_template', 'template_id', p_template_id));
    inserted := inserted + 1;
  end loop;
  if inserted = 0 then
    raise exception 'SCHEDULE: Add at least one task to the selected template.';
  end if;

  insert into public.app_event_task_templates (event_id, template_id) values (p_event_id, p_template_id);
  return inserted;
end
$$;
revoke all on function public.app_apply_event_task_template(uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.app_apply_event_task_template(uuid, uuid, uuid, integer) to service_role;

create function public.app_record_offline_payment(
  p_actor uuid,p_record uuid,p_key uuid,p_amount integer,p_tender text,p_note text,
  p_received timestamptz,p_purpose text,p_target text
) returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  item public.app_records;
  prior public.app_payments;
  paid_total integer;
begin
  select * into item from public.app_records where id=p_record for update;
  if item.id is null then raise exception 'PAYMENT: This billing record is unavailable.'; end if;
  select * into prior from public.app_payments where id=p_key;
  if prior.id is not null then
    if prior.record_id<>p_record or prior.amount<>p_amount or prior.tender<>p_tender or prior.reference is distinct from p_note
      or prior.paid_at is distinct from p_received then
      raise exception 'PAYMENT: This payment request has already been used.';
    end if;
    return item;
  end if;
  if not exists (select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: A manager is needed to record offline payments.';
  end if;
  if item.kind not in ('invoice','pass','reservation','sale') or item.status not in ('open','overdue','pending','confirmed')
      or item.hold_until <= clock_timestamp() then
    raise exception 'PAYMENT: This record does not currently accept payment.';
  end if;
  if p_tender not in ('cash','check','bank','other') or p_amount is null or p_amount<=0 then
    raise exception 'PAYMENT: Enter a positive amount and choose a tender.';
  end if;
  if exists (select 1 from public.app_payments where record_id=item.id and status in ('open','issue')) then
    raise exception 'PAYMENT: Finish or expire the active online checkout before recording an offline payment.';
  end if;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id=item.id and status in ('paid','refunded');
  if p_amount > item.amount_cents - paid_total then
    raise exception 'PAYMENT: This receipt exceeds the remaining balance.';
  end if;
  insert into public.app_payments (id,record_id,purpose,amount,currency,status,tender,reference,paid_at,recorded_by)
    values(p_key,item.id,p_purpose,p_amount,'usd','paid',p_tender,p_note,p_received,p_actor);
  paid_total := paid_total + p_amount;
  update public.app_records set
    status = case when paid_total>=item.amount_cents then coalesce(p_target,status) else status end,
    hold_until = case when paid_total>=item.amount_cents and p_target in ('confirmed','reserved') then null else hold_until end,
    data=data || jsonb_build_object('paid_cents',paid_total,'payment_status',
      case when paid_total>=item.amount_cents then 'paid' else 'partial' end),
    version=version+1,updated_at=now() where id=item.id returning * into item;
  if paid_total>=item.amount_cents and p_target in ('confirmed','reserved') then
    update public.app_allocations set expires_at=null where record_id=item.id;
  end if;
  insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'offline_payment_received',
    jsonb_build_object('payment',p_key,'amount',p_amount,'tender',p_tender,'received_at',p_received));
  return item;
end;
$$;

create function public.app_reverse_offline_payment(p_actor uuid,p_record uuid,p_payment uuid,p_reason text)
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  item public.app_records;
  payment public.app_payments;
  paid_total integer;
begin
  if not exists (select 1 from public.app_profiles where id=p_actor and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: A manager is needed to reverse offline payments.';
  end if;
  select * into item from public.app_records where id=p_record for update;
  select * into payment from public.app_payments where id=p_payment and record_id=p_record for update;
  if item.id is null or payment.id is null or payment.tender='stripe' then
    raise exception 'PAYMENT: This offline receipt is unavailable.';
  end if;
  if payment.status='refunded' then return item; end if;
  if exists (select 1 from public.app_payments where record_id=item.id and status in ('open','issue')) then
    raise exception 'PAYMENT: Finish or expire the active online checkout before reversing an offline payment.';
  end if;
  update public.app_payments set status='refunded',refunded=amount where id=payment.id;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id=item.id and status in ('paid','refunded');
  update public.app_records set status=case when kind in ('invoice','sale') and status='paid' then 'open' else status end,
    data=data || jsonb_build_object('paid_cents',paid_total,'payment_status',
      case when paid_total=0 then 'unpaid' else 'partial' end),
    version=version+1, updated_at=now() where id=item.id returning * into item;
  insert into public.app_events(record_id,actor_id,type,detail) values(item.id,p_actor,'offline_payment_reversed',
    jsonb_build_object('payment',p_payment,'amount',payment.amount,'reason',p_reason));
  return item;
end;
$$;

revoke all on function public.app_record_offline_payment(uuid,uuid,uuid,integer,text,text,timestamptz,text,text),
  public.app_reverse_offline_payment(uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.app_record_offline_payment(uuid,uuid,uuid,integer,text,text,timestamptz,text,text),
  public.app_reverse_offline_payment(uuid,uuid,uuid,text) to service_role;

create sequence public.app_venue_invoice_number;
create sequence public.app_venue_agreement_number;
grant usage on sequence public.app_venue_agreement_number to service_role;
create unique index app_venue_invoice_issue_key on public.app_records((data->>'issue_key'))
  where kind='invoice' and data ? 'issue_key';

create function public.app_issue_venue_invoice(p_event uuid,p_actor uuid,p_stage text,p_key uuid,p_due date,p_extra integer,
  p_description text,p_scheduled boolean) returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  booking public.app_records;
  invoice public.app_records;
  issue_key text;
  document_number text;
  line_title text;
  cents integer;
  issued_total integer;
begin
  select * into booking from public.app_records where id=p_event and kind='event' for update;
  if booking.id is null or booking.status not in ('accepted','confirmed','completed') or booking.customer_id is null then
    raise exception 'PAYMENT: Accept the event and select a customer before issuing an invoice.';
  end if;
  if p_stage not in ('deposit','balance','extra','installment') then raise exception 'PAYMENT: Choose an invoice type.'; end if;
  issue_key := p_event::text||':'||p_stage||case when p_stage in ('extra','installment') then ':'||p_key::text else '' end;
  select * into invoice from public.app_records where kind='invoice' and data->>'issue_key'=issue_key;
  if invoice.id is not null then return invoice; end if;

  select coalesce(sum(amount_cents),0)::integer into issued_total from public.app_records
    where kind='invoice' and parent_id=booking.id and status<>'void' and data->>'invoice_stage'<>'extra';
  if p_stage='deposit' then
    line_title:='Booking deposit';
    cents:=least(coalesce((booking.data->>'deposit')::integer,0),booking.amount_cents-issued_total);
  elsif p_stage='balance' then
    line_title:='Remaining booking balance';
    cents:=booking.amount_cents-issued_total;
  elsif p_stage='installment' then
    line_title:=p_description;
    cents:=case when p_extra=-1 then booking.amount_cents-issued_total else p_extra end;
    if cents>booking.amount_cents-issued_total then raise exception 'PAYMENT: The installment exceeds the unbilled total.'; end if;
  else
    line_title:=p_description;
    cents:=p_extra;
  end if;
  if cents<=0 or p_due is null or coalesce(length(line_title),0)=0 then
    raise exception 'PAYMENT: Enter a due date and a positive amount with a description.';
  end if;
  document_number:='INV-'||nextval('public.app_venue_invoice_number')::text;
  insert into public.app_records(kind,title,status,data,location_id,customer_id,parent_id,amount_cents)
    values('invoice',left(document_number||' · '||booking.title,180),case when p_scheduled then 'scheduled' else 'open' end,
      jsonb_build_object('event',booking.id,'location',booking.location_id,'customer',booking.customer_id,
        'amount',cents,'line_items',jsonb_build_array(jsonb_build_object('description',line_title,'quantity',1,'unit_cents',cents)),
        'due_on',p_due,'invoice_stage',p_stage,'document_number',document_number,'send_reminders',false,
        'issue_key',issue_key,'timezone',coalesce(booking.data->>'timezone','America/Los_Angeles')),
      booking.location_id,booking.customer_id,booking.id,cents) returning * into invoice;
  insert into public.app_events(record_id,actor_id,type,detail) values
    (invoice.id,p_actor,'invoice_created',jsonb_build_object('stage',p_stage,'amount',cents,'scheduled',p_scheduled));
  return invoice;
end;
$$;

create function public.app_venue_deposit_on_acceptance()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if new.kind='event' and new.status='accepted' and old.status<>'accepted' and new.customer_id is not null and
     coalesce((new.data->>'deposit')::integer,0)>0 then
    perform public.app_issue_venue_invoice(new.id,null,'deposit',new.id,
      (now() at time zone coalesce(new.data->>'timezone','America/Los_Angeles'))::date,0,'',false);
  end if;
  return new;
end;
$$;
create trigger app_venue_deposit_on_acceptance after update on public.app_records
  for each row execute function public.app_venue_deposit_on_acceptance();

revoke all on function public.app_issue_venue_invoice(uuid,uuid,text,uuid,date,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.app_issue_venue_invoice(uuid,uuid,text,uuid,date,integer,text,boolean) to service_role;

create function public.app_operator_search(p_actor uuid,p_term text,p_kinds text[])
returns setof public.app_records language sql stable set search_path=public,pg_catalog as $$
  select item.*
  from public.app_records item
  join public.app_profiles actor on actor.id=p_actor and actor.active and actor.role in ('owner','manager','staff')
  where (actor.role<>'staff' or actor.location_id is null or item.location_id=actor.location_id or item.id=actor.location_id)
    and item.kind=any(p_kinds) and length(trim(p_term)) between 2 and 100
    and (strpos(lower(concat_ws(' ',item.title,item.data->>'company',item.data->>'document_number',
           item.data->>'address',item.data->>'email',item.data->>'code')),lower(trim(p_term)))>0
      or (length(regexp_replace(p_term,'[^0-9]','','g'))>=4
        and strpos(regexp_replace(coalesce(item.data->>'phone',''),'[^0-9]','','g'),regexp_replace(p_term,'[^0-9]','','g'))>0))
  order by (lower(item.title)=lower(trim(p_term))) desc,item.updated_at desc
  limit 60;
$$;
revoke all on function public.app_operator_search(uuid,text,text[]) from public,anon,authenticated;
grant execute on function public.app_operator_search(uuid,text,text[]) to service_role;

create table public.app_venue_signers (
  agreement_id uuid not null references public.app_records(id),
  signer_role text not null,
  email text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  code_hash text,
  code_expires timestamptz,
  code_sent timestamptz,
  attempts integer not null default 0,
  signed_name text,
  signed_at timestamptz,
  declined_at timestamptz,
  primary key(agreement_id,signer_role)
);
alter table public.app_venue_signers enable row level security;
revoke all on public.app_venue_signers from public,anon,authenticated;
grant all on public.app_venue_signers to service_role;

create function public.app_send_venue_agreement(p_agreement uuid,p_actor uuid,p_version integer,p_digest text,p_signers jsonb)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  entry jsonb;
begin
  select * into item from public.app_records where id=p_agreement and kind='agreement' for update;
  if item.id is null or item.version<>p_version or item.status not in ('draft','out_for_signature') then
    raise exception 'STALE: The agreement changed. Refresh and try again.';
  end if;
  if item.data ? 'document_hash' and item.data->>'document_hash' is distinct from p_digest then
    raise exception 'SCHEDULE: The terms have already been issued.';
  end if;
  for entry in select value from jsonb_array_elements(p_signers) loop
    insert into public.app_venue_signers(agreement_id,signer_role,email,token_hash,expires_at)
      values(item.id,entry->>'role',entry->>'email',entry->>'hash',now()+interval '3 days')
      on conflict (agreement_id,signer_role) do update
        set token_hash=excluded.token_hash,expires_at=excluded.expires_at,code_hash=null,code_expires=null,code_sent=null,attempts=0
        where app_venue_signers.signed_at is null and app_venue_signers.declined_at is null;
    if found then
      insert into public.app_messages(record_id,channel,recipient,subject,body,private_message)
        values(item.id,'email',entry->>'email','Review and sign '||item.title,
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

create function public.app_venue_signing_code(p_token text,p_proof text,p_text text)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare
  signer public.app_venue_signers;
begin
  select * into signer from public.app_venue_signers where token_hash=p_token for update;
  if signer.agreement_id is null or signer.expires_at<=now() or signer.signed_at is not null or signer.declined_at is not null
    or not exists(select 1 from public.app_records where id=signer.agreement_id and status='out_for_signature') then return 'unavailable'; end if;
  if signer.code_sent>now()-interval '1 minute' then return 'wait'; end if;
  update public.app_venue_signers set code_hash=p_proof,code_expires=now()+interval '10 minutes',code_sent=now(),attempts=0
    where token_hash=p_token;
  insert into public.app_messages(record_id,channel,recipient,subject,body,private_message)
    values(signer.agreement_id,'email',signer.email,'Agreement verification code',p_text,true);
  return 'queued';
end;
$$;

create function public.app_finish_venue_signing(p_token text,p_proof text,p_name text,p_decline boolean)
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

revoke all on function public.app_send_venue_agreement(uuid,uuid,integer,text,jsonb),
  public.app_venue_signing_code(text,text,text),public.app_finish_venue_signing(text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.app_send_venue_agreement(uuid,uuid,integer,text,jsonb),
  public.app_venue_signing_code(text,text,text),public.app_finish_venue_signing(text,text,text,boolean) to service_role;

create function public.app_undo_import(p_actor uuid,p_batch uuid)
returns table(id uuid,status text) language plpgsql set search_path=public,pg_catalog as $$
declare batch public.app_import_batches; entry public.app_import_batch_records; item public.app_records;
  outcome text; actor_location uuid;
begin
  select p.location_id into actor_location from public.app_profiles p
    where p.id=p_actor and p.active and p.role in ('owner','manager','staff');
  if not found then raise exception 'STALE: This import cannot be undone.'; end if;
  select * into batch from public.app_import_batches b where b.id=p_batch and b.owner_id=p_actor for update;
  if batch.id is null then raise exception 'STALE: This import batch is unavailable.'; end if;
  if batch.undone_at is not null then
    return query select r.record_id,r.undo_status from public.app_import_batch_records r where r.batch_id=p_batch;
    return;
  end if;
  for entry in select * from public.app_import_batch_records r where r.batch_id=p_batch order by r.saved_at desc,r.record_id loop
    select * into item from public.app_records r where r.id=entry.record_id for update;
    outcome:='kept';
    if item.id is null then outcome:='removed';
    elsif item.version=entry.saved_version and (actor_location is null or item.location_id=actor_location)
      and not exists(select 1 from public.app_events e where e.record_id=item.id and e.type<>'created')
      and not exists(select 1 from public.app_files f where f.record_id=item.id)
      and not exists(select 1 from public.app_messages m where m.record_id=item.id)
      and not exists(select 1 from public.app_portal_links l where l.record_id=item.id)
      and not exists(select 1 from public.app_records r where r.id<>item.id and r.data::text like ('%'||item.id::text||'%')) then
      begin
        delete from public.app_records r where r.id=item.id;
        outcome:='removed';
      exception when foreign_key_violation then
        outcome:='kept';
      end;
    end if;
    update public.app_import_batch_records r set undo_status=outcome where r.batch_id=p_batch and r.record_id=entry.record_id;
    id:=entry.record_id;status:=outcome;return next;
  end loop;
  update public.app_import_batches b set undone_at=now() where b.id=p_batch;
end;
$$;
revoke all on function public.app_undo_import(uuid,uuid) from public,anon,authenticated;
grant execute on function public.app_undo_import(uuid,uuid) to service_role;

create table public.app_venue_receipts (
  id uuid primary key,
  event_id uuid not null references public.app_records(id),
  received_at timestamptz not null,
  tender text not null check(tender in ('cash','check','bank','other')),
  reference text not null,
  request_rows jsonb not null check(jsonb_typeof(request_rows)='array'),
  posted_by uuid not null references public.app_profiles(id),
  reversed_by uuid references public.app_profiles(id),
  reversed_at timestamptz,
  reversal_reason text
);
create table public.app_venue_receipt_items (
  receipt_id uuid not null references public.app_venue_receipts(id),
  invoice_id uuid not null references public.app_records(id),
  payment_id uuid not null unique references public.app_payments(id),
  amount integer not null check(amount>0),
  primary key(receipt_id,invoice_id)
);
alter table public.app_venue_receipts enable row level security;
alter table public.app_venue_receipt_items enable row level security;
revoke all on public.app_venue_receipts,public.app_venue_receipt_items from anon,authenticated;
grant select,insert,update on public.app_venue_receipts,public.app_venue_receipt_items to service_role;

create function public.app_post_venue_receipt(p_user uuid,p_event uuid,p_receipt uuid,p_received timestamptz,
  p_tender text,p_reference text,p_rows jsonb)
returns uuid language plpgsql set search_path=public,pg_catalog as $$
declare header public.app_venue_receipts; item record; target public.app_records; pay uuid;
begin
  if not exists(select 1 from public.app_profiles where id=p_user and active and role in ('owner','manager')) then
    raise exception 'PAYMENT: This receipt requires a manager.';
  end if;
  if jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows) not between 1 and 30 then
    raise exception 'PAYMENT: Enter amounts for one to thirty invoices.';
  end if;
  perform id from public.app_records where id=p_event and kind='event' for update;
  if not found then raise exception 'PAYMENT: The event is unavailable.';end if;
  select * into header from public.app_venue_receipts where id=p_receipt for update;
  if header.id is not null then
    if header.event_id=p_event and header.request_rows=p_rows and header.tender=p_tender and header.reference=p_reference
      and header.received_at=p_received then return header.id;end if;
    raise exception 'PAYMENT: This receipt request has already been used.';
  end if;
  insert into public.app_venue_receipts(id,event_id,received_at,tender,reference,request_rows,posted_by)
    values(p_receipt,p_event,p_received,p_tender,p_reference,p_rows,p_user);
  for item in select * from jsonb_to_recordset(p_rows) as item(id uuid,cents integer) order by id loop
    select * into target from public.app_records where id=item.id and kind='invoice' and parent_id=p_event for update;
    if target.id is null then raise exception 'PAYMENT: Choose invoices for this event.';end if;
    pay:=gen_random_uuid();
    perform public.app_record_offline_payment(p_user,target.id,pay,item.cents,p_tender,p_reference,p_received,'invoice','paid');
    insert into public.app_venue_receipt_items(receipt_id,invoice_id,payment_id,amount)
      values(p_receipt,target.id,pay,item.cents);
  end loop;
  insert into public.app_events(record_id,type,actor_id,detail) values(p_event,'receipt_allocated',p_user,
    jsonb_build_object('receipt',p_receipt,'invoices',jsonb_array_length(p_rows)));
  return p_receipt;
end;
$$;

create function public.app_reverse_venue_receipt(p_user uuid,p_event uuid,p_receipt uuid,p_reason text)
returns uuid language plpgsql set search_path=public,pg_catalog as $$
declare receipt public.app_venue_receipts; item public.app_venue_receipt_items;
begin
  if not exists(select 1 from public.app_profiles where id=p_user and active and role in ('owner','manager'))
    or length(trim(p_reason)) not between 2 and 400 then raise exception 'PAYMENT: A manager and a reason are needed to reverse a receipt.';end if;
  perform id from public.app_records where id=p_event and kind='event' for update;
  select * into receipt from public.app_venue_receipts where id=p_receipt and event_id=p_event for update;
  if receipt.id is null then raise exception 'PAYMENT: This receipt is unavailable.';end if;
  if receipt.reversed_at is not null then return receipt.id;end if;
  for item in select * from public.app_venue_receipt_items where receipt_id=receipt.id order by invoice_id loop
    perform public.app_reverse_offline_payment(p_user,item.invoice_id,item.payment_id,p_reason);
  end loop;
  update public.app_venue_receipts set reversed_at=now(),reversed_by=p_user,reversal_reason=p_reason where id=receipt.id;
  insert into public.app_events(record_id,type,actor_id,detail) values(p_event,'receipt_reversed',p_user,
    jsonb_build_object('receipt',receipt.id,'reason',p_reason));
  return receipt.id;
end;
$$;
revoke all on function public.app_post_venue_receipt(uuid,uuid,uuid,timestamptz,text,text,jsonb),
  public.app_reverse_venue_receipt(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.app_post_venue_receipt(uuid,uuid,uuid,timestamptz,text,text,jsonb),
  public.app_reverse_venue_receipt(uuid,uuid,uuid,text) to service_role;

create function public.app_repeat_venue_event(p_actor uuid,p_source uuid,p_version integer,p_copies jsonb)
returns jsonb language plpgsql set search_path=public,pg_catalog as $$
declare
  original public.app_records;
  entry jsonb;
  draft jsonb;
  day text;
  outcomes jsonb := '[]'::jsonb;
  failure text;
begin
  select * into original from public.app_records where id=p_source and kind='event' for update;
  if original.id is null or not exists(
    select 1 from public.app_profiles actor where actor.id=p_actor and actor.active and
    (actor.role in ('owner','manager') or actor.role='staff' and (actor.location_id is null or actor.location_id=original.location_id))
  ) then raise exception 'SCHEDULE: This event is unavailable.'; end if;
  if original.version<>p_version then raise exception 'STALE: Reopen this event before creating copies.'; end if;
  if original.status<>'confirmed' or original.starts_at is null or original.starts_at<=now()
    or jsonb_array_length(p_copies) not between 1 and 12 then
    raise exception 'SCHEDULE: Use a confirmed event and choose one to twelve future occurrences.';
  end if;
  for entry in select value from jsonb_array_elements(p_copies) loop
    day:=entry->>'day';
    draft:=entry->'row';
    if entry ? 'issue' then
      outcomes:=outcomes||jsonb_build_object('day',day,'state','unavailable','detail',entry->>'issue');
      continue;
    end if;
    if (draft->>'kind') is distinct from 'event' or (draft->>'status') is distinct from 'confirmed'
      or (draft->>'location_id')::uuid is distinct from original.location_id
      or (draft->>'customer_id')::uuid is distinct from original.customer_id
      or (draft->'data'->'spaces') is distinct from (original.data->'spaces')
      or (draft->>'starts_at')::timestamptz<=original.starts_at then
      raise exception 'SCHEDULE: Copies must use the original rooms and venue.';
    end if;
    if exists(select 1 from public.app_records where id=(draft->>'id')::uuid) then
      outcomes:=outcomes||jsonb_build_object('day',day,'state','already_scheduled');
      continue;
    end if;
    begin
      perform public.app_save_record(p_actor,draft,
        array(select value::uuid from jsonb_array_elements_text(entry->'resources')),
        p_event=>jsonb_build_object('origin','weekly_room_repeat','source_id',p_source));
      outcomes:=outcomes||jsonb_build_object('day',day,'state','created');
    exception when raise_exception then
      get stacked diagnostics failure=message_text;
      if failure !~ '^(CAPACITY|SCHEDULE):' then raise; end if;
      outcomes:=outcomes||jsonb_build_object('day',day,'state','conflict','detail',regexp_replace(failure,'^[A-Z_]+: *',''));
    end;
  end loop;
  return outcomes;
end;
$$;
revoke all on function public.app_repeat_venue_event(uuid,uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.app_repeat_venue_event(uuid,uuid,integer,jsonb) to service_role;
