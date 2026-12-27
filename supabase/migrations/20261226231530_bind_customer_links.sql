alter table public.app_records add column customer_revision integer not null default 0;
alter table public.app_portal_links add column customer_revision integer not null default 0;
create index app_portal_links_record on public.app_portal_links(record_id);

-- The original customer cannot be established for links issued before this migration.
update public.app_portal_links set expires_at = '-infinity'
  where expires_at > statement_timestamp();

create function public.app_expire_links_on_customer_change()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  new.customer_revision := old.customer_revision + 1;
  update public.app_portal_links set expires_at = statement_timestamp()
    where record_id = old.id and expires_at > statement_timestamp();
  return new;
end;
$$;

create trigger app_expire_links_on_customer_change
  before update of customer_id on public.app_records
  for each row when (old.customer_id is distinct from new.customer_id)
  execute function public.app_expire_links_on_customer_change();

create function public.app_check_portal_link_customer()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
  current_revision integer;
begin
  -- Serialize issuance with customer changes. Intake creates its new record at revision zero.
  select customer_revision into current_revision from public.app_records
    where id = new.record_id for share;
  if new.customer_revision is distinct from current_revision then
    raise exception 'STALE: The customer changed. Refresh before creating a link.';
  end if;
  return new;
end;
$$;

create trigger app_check_portal_link_customer
  before insert on public.app_portal_links
  for each row execute function public.app_check_portal_link_customer();

revoke all on function public.app_expire_links_on_customer_change(),
  public.app_check_portal_link_customer() from public, anon, authenticated;
