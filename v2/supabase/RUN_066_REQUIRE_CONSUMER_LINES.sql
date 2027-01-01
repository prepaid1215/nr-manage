-- Do not report a combined collection as SUCCESS when the consumer detail handoff is missing.
-- The existing AFTER trigger stores the detail rows and removes them from the snapshot.
begin;

create or replace function public.nrc_require_consumer_lines()
returns trigger language plpgsql set search_path=public as $$
declare
  payload jsonb;
  lines jsonb;
  summary jsonb;
  kt_count integer;
  lg_count integer;
begin
  if new.status <> 'SUCCESS' or old.status = 'SUCCESS' then return new; end if;

  select s.payload into payload from public.nrc_sync_snapshots s
   where s.id=new.snapshot_id and s.owner_id=new.owner_id and s.source_account_id=new.source_account_id;
  if payload is null then
    raise exception 'Consumer line collection missing snapshot payload';
  end if;
  if payload->>'sourceAccountId' is distinct from new.source_account_id then
    raise exception 'Consumer line collection source account mismatch';
  end if;
  if payload->>'consumerLinesAvailable' is distinct from 'true' then
    raise exception 'Consumer line collection details were not collected';
  end if;

  lines := payload->'consumerLines';
  summary := payload->'consumerSummary';
  if jsonb_typeof(lines) <> 'object'
     or jsonb_typeof(lines->'KT망') <> 'array'
     or jsonb_typeof(lines->'LG망') <> 'array' then
    raise exception 'Consumer line collection detail lists are missing';
  end if;
  if jsonb_typeof(summary) <> 'object'
     or coalesce(summary->>'KT망','') !~ '^[0-9]+$'
     or coalesce(summary->>'LG망','') !~ '^[0-9]+$' then
    raise exception 'Consumer line collection summary counts are missing';
  end if;

  kt_count := jsonb_array_length(lines->'KT망');
  lg_count := jsonb_array_length(lines->'LG망');
  if kt_count > 5000 or lg_count > 5000 then
    raise exception 'Consumer line collection exceeds the allowed row limit';
  end if;
  if kt_count <> (summary->>'KT망')::integer or lg_count <> (summary->>'LG망')::integer then
    raise exception 'Consumer line collection summary and detail counts differ';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_nrc_require_consumer_lines on public.nrc_sync_jobs;
create trigger trg_nrc_require_consumer_lines
  before update of status on public.nrc_sync_jobs
  for each row execute function public.nrc_require_consumer_lines();

notify pgrst,'reload schema';
commit;
