create table public.app_proposal_acceptances (
  record_id uuid primary key references public.app_records(id),
  audience jsonb not null,
  reviewed_version integer not null,
  digest text not null,
  snapshot jsonb not null,
  signed_name text not null,
  signed_at timestamptz not null default now()
);
alter table public.app_proposal_acceptances enable row level security;
revoke all on public.app_proposal_acceptances from public,anon,authenticated;
grant select,insert on public.app_proposal_acceptances to service_role;

create function public.app_record_labels(p_ids jsonb) returns jsonb
language sql stable set search_path=public,pg_catalog as $$
  select coalesce(jsonb_agg(coalesce(item.title,entry.value) order by entry.ordinality),'[]'::jsonb)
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
    'space_ids',item.data->'spaces','menu_ids',item.data->'menus','package_id',item.data->'package');
  return jsonb_build_object('version',item.version,'digest',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'snapshot',snapshot);
end;
$$;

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
  scope:=public.app_guest_audience(item.id);
  insert into public.app_proposal_acceptances(record_id,audience,reviewed_version,digest,snapshot,signed_name)
    values(item.id,scope,p_version,p_digest,reviewed->'snapshot',trim(p_name));
  rooms:=array(select value::uuid from jsonb_array_elements_text(coalesce(item.data->'spaces','[]'::jsonb)));
  return public.app_save_record(null,to_jsonb(item)||jsonb_build_object('status','accepted','data',
    item.data||jsonb_build_object('signed_name',trim(p_name),'signed_at',now(),'accepted_digest',p_digest)),
    rooms,p_event=>jsonb_build_object('origin','guest','signature',trim(p_name),'consent',true,'digest',p_digest));
end;
$$;
revoke all on function public.app_record_labels(jsonb),public.app_proposal_review(uuid,integer),
  public.app_accept_guest_proposal(text,uuid,integer,text,text,boolean) from public,anon,authenticated;
grant execute on function public.app_record_labels(jsonb),public.app_proposal_review(uuid,integer),
  public.app_accept_guest_proposal(text,uuid,integer,text,text,boolean) to service_role;
