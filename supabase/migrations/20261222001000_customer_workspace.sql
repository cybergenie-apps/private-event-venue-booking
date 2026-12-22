create function public.app_customer_workspace(p_customer uuid) returns setof public.app_records
language sql stable set search_path=public,pg_catalog as $$
  select item.* from public.app_records person join public.app_records item
    on item.id=person.id or item.customer_id=person.id
    where person.id=p_customer and person.kind='customer' and person.status='active' and
      (item.id=person.id or item.kind='inquiry' or
        (person.data->>'identity_state' is distinct from 'provisional' and
          (item.kind='event' or (item.kind='invoice' and item.status in ('open','overdue','paid') and exists(
            select 1 from public.app_records event where event.id=item.parent_id and event.kind='event' and
              event.customer_id=item.customer_id and event.location_id is not distinct from item.location_id)))))
    order by item.created_at desc limit 1000;
$$;
revoke all on function public.app_customer_workspace(uuid) from public,anon,authenticated;
grant execute on function public.app_customer_workspace(uuid) to service_role;
