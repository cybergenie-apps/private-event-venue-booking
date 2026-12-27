create function public.app_lock_portal_revision(p_record uuid,p_revision integer)
returns void language plpgsql set search_path = pg_catalog as $$
declare
  current_revision integer;
begin
  select customer_revision into current_revision from public.app_records where id=p_record for share;
  if not found or current_revision is distinct from p_revision then
    raise exception 'STALE: The customer changed. Refresh before using the link.';
  end if;
end;
$$;

create or replace function public.app_check_portal_link_customer()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  perform public.app_lock_portal_revision(new.record_id,new.customer_revision);
  return new;
end;
$$;

create function public.app_issue_portal_link(p_record uuid,p_revision integer,p_hash text,p_expires timestamptz,
  p_source uuid,p_source_revision integer)
returns void language plpgsql set search_path = pg_catalog as $$
begin
  if p_source is not null then
    perform public.app_lock_portal_revision(p_source,p_source_revision);
  end if;
  insert into public.app_portal_links(record_id,customer_revision,token_hash,expires_at)
    values(p_record,p_revision,p_hash,p_expires);
end;
$$;

create function public.app_record_portal_message(p_record uuid,p_revision integer,p_message text)
returns void language plpgsql set search_path = pg_catalog as $$
begin
  perform public.app_lock_portal_revision(p_record,p_revision);
  insert into public.app_events(record_id,type,detail)
    values(p_record,'guest_message',jsonb_build_object('message',p_message));
end;
$$;

revoke all on function public.app_lock_portal_revision(uuid,integer),
  public.app_issue_portal_link(uuid,integer,text,timestamptz,uuid,integer),
  public.app_record_portal_message(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.app_lock_portal_revision(uuid,integer),
  public.app_issue_portal_link(uuid,integer,text,timestamptz,uuid,integer),
  public.app_record_portal_message(uuid,integer,text) to service_role;
