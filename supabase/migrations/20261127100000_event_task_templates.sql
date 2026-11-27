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
