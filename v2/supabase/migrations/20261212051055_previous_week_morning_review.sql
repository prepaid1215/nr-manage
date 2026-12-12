begin;

alter table public.nrc_sync_schedules add column if not exists verify_previous_week boolean not null default false;
alter table public.nrc_sync_schedules add constraint nrc_previous_week_timing check (
  not verify_previous_week or (frequency='monthly' and timezone='Asia/Seoul' and run_time=time '09:00'
    and month_days @> array[1,9,16,24]::smallint[] and month_days <@ array[1,9,16,24]::smallint[])
);
create unique index nrc_one_previous_week_schedule on public.nrc_sync_schedules(owner_id,source_account_id)
  where verify_previous_week;

-- Preserve the target when a late PC receives one job containing several missed weeks.
create function public.nrc_tag_closing_slots() returns trigger language plpgsql set search_path=public as $$
begin
  if new.scheduled_slots is null then return new; end if;
  select jsonb_agg(case when s.verify_previous_week and not slot ? 'closing_date' then
    slot || jsonb_build_object('closing_date',((slot->>'at')::timestamptz at time zone 'Asia/Seoul')::date - 1)
    else slot end order by ord) into new.scheduled_slots
  from jsonb_array_elements(new.scheduled_slots) with ordinality a(slot,ord)
  left join public.nrc_sync_schedules s on s.id=(slot->>'schedule_id')::uuid
    and s.owner_id=new.owner_id and s.source_account_id=new.source_account_id;
  return new;
end; $$;
create trigger nrc_tag_closing_slots before insert or update of scheduled_slots on public.nrc_sync_jobs
  for each row execute function public.nrc_tag_closing_slots();

create or replace function public.claim_cloud_sync_job(p_worker_id text)
returns setof public.nrc_sync_jobs language plpgsql security invoker set search_path=public as $$
declare v_job uuid; v_device uuid; v_owner uuid; v_version text;
begin
  if p_worker_id like 'pc-pool:%' then
    v_owner:=split_part(p_worker_id,':',2)::uuid;
    v_device:=split_part(p_worker_id,':',3)::uuid;
    select collector_version into v_version from public.nrc_sync_devices where id=v_device and owner_id=v_owner and revoked_at is null for update;
    if not found then raise exception '등록 해제된 PC입니다.' using errcode='42501'; end if;
  end if;
  select j.id into v_job from public.nrc_sync_jobs j join public.nrc_cloud_credentials c
    on c.owner_id=j.owner_id and c.source_account_id=j.source_account_id
    where j.status='QUEUED'
      and (j.target_device_id is null or j.target_device_id=v_device or j.preferred_until<=now())
      and (v_device is null or not (v_device = any(coalesce(j.failed_device_ids, '{}'::uuid[]))))
      and (not coalesce(j.scheduled_slots @? '$[*].closing_date',false)
           or substring(v_version from '^[0-9]{8}') >= '20261212')
    order by (j.target_device_id=v_device) desc nulls last,j.requested_at
    for update of j skip locked limit 1;
  if v_job is null then return; end if;
  return query update public.nrc_sync_jobs set status='CLAIMED',worker_type='CLOUD',
    cloud_worker_id=p_worker_id,claimed_at=now(),updated_at=now(),message='승인된 PC에 작업 배정 중'
    where id=v_job and status='QUEUED' returning *;
end; $$;
revoke all on function public.claim_cloud_sync_job(text) from public,anon,authenticated;
grant execute on function public.claim_cloud_sync_job(text) to service_role;


-- The retired local-only collector cannot read previous weeks.
create or replace function public.claim_nrc_sync_job(p_device_id uuid)
returns setof public.nrc_sync_jobs
language plpgsql
security invoker
set search_path=public
as $$
declare
  v_owner_id uuid;
  v_source_account_id text;
  v_job_id uuid;
begin
  select owner_id,source_account_id into v_owner_id,v_source_account_id
  from public.nrc_sync_devices
  where id=p_device_id and owner_id=auth.uid();

  if v_owner_id is null then
    raise exception '등록되지 않은 수집 PC입니다.';
  end if;

  select id into v_job_id
  from public.nrc_sync_jobs
  where owner_id=v_owner_id
    and status='QUEUED'
    and not coalesce(scheduled_slots @? '$[*].closing_date',false)
    and (target_device_id is null or target_device_id=p_device_id)
    and (source_account_id is null or source_account_id=v_source_account_id)
  order by requested_at
  for update skip locked
  limit 1;

  if v_job_id is null then
    return;
  end if;

  return query
  update public.nrc_sync_jobs
  set status='CLAIMED', claimed_by=p_device_id, claimed_at=now(),
      updated_at=now(), message='수집 PC가 작업을 가져왔습니다.'
  where id=v_job_id and status='QUEUED'
  returning *;
end;
$$;

grant execute on function public.claim_nrc_sync_job(uuid) to authenticated;



-- A shared PC only sees dates for its own active lease, including across account owners.
create function public.pc_job_closing_dates(p_device uuid,p_job uuid) returns date[]
language sql stable security definer set search_path='' as $$
  select array(select distinct (slot->>'closing_date')::date
    from public.nrc_sync_jobs j
    join public.nrc_sync_devices d on d.id=p_device and d.owner_id=auth.uid() and d.revoked_at is null
    cross join lateral jsonb_array_elements(j.scheduled_slots) slot
    where j.id=p_job and j.status='RUNNING'
      and j.cloud_worker_id='pc-pool:'||auth.uid()::text||':'||p_device::text and slot ? 'closing_date'
    order by 1 desc);
$$;
revoke all on function public.pc_job_closing_dates(uuid,uuid) from public,anon;
grant execute on function public.pc_job_closing_dates(uuid,uuid) to authenticated;

create table public.nrc_closing_reviews (
  owner_id uuid not null references public.profiles(id) on delete cascade,
  source_account_id text not null, member_no text not null, closing_date date not null,
  checked_at timestamptz not null, rank_name text not null, certified_rank text not null,
  total_lines integer not null check(total_lines>=0), real_lines integer not null check(real_lines>=0),
  primary key(owner_id,source_account_id,closing_date)
);
alter table public.nrc_closing_reviews enable row level security;
revoke all on public.nrc_closing_reviews from public,anon,authenticated;
grant select on public.nrc_closing_reviews to authenticated;
grant select,insert,update on public.nrc_closing_reviews to service_role;
create policy nrc_read_own_closing_reviews on public.nrc_closing_reviews for select to authenticated using(owner_id=(select auth.uid()));

create function public.nrc_save_closing_reviews() returns trigger language plpgsql set search_path=public as $$
declare payload jsonb; member_no text; closing date; review jsonb; checked timestamptz;
begin
  if new.status<>'SUCCESS' or old.status='SUCCESS' or not coalesce(new.scheduled_slots @? '$[*].closing_date',false)
    then return new; end if;
  if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
  select s.payload into strict payload from public.nrc_sync_snapshots s where s.id=new.snapshot_id
    and s.owner_id=new.owner_id and s.source_account_id=new.source_account_id;
  member_no := payload->'rstLst'->0->>'userId';
  if nullif(member_no,'') is null then raise exception '전회차 본인 회원번호가 없습니다.'; end if;
  for closing in select distinct (slot->>'closing_date')::date from jsonb_array_elements(new.scheduled_slots) slot
    where slot ? 'closing_date' loop
    select value into strict review from jsonb_array_elements(payload->'closingReviews') where value->>'closingDate'=closing::text;
    checked := (review->>'checkedAt')::timestamptz;
    if checked is null or checked < ((closing+1+time '09:00') at time zone 'Asia/Seoul') or checked>now()+interval '5 minutes'
      or nullif(review->>'rank','') is null or nullif(review->>'certified','') is null then
      raise exception '전회차 조회 시각 또는 직급을 확인할 수 없습니다.';
    end if;
    insert into public.nrc_closing_reviews as saved values(new.owner_id,new.source_account_id,member_no,closing,
      checked,review->>'rank',review->>'certified',(review->>'totalLines')::integer,(review->>'realLines')::integer)
    on conflict(owner_id,source_account_id,closing_date) do update set
      member_no=excluded.member_no,checked_at=excluded.checked_at,rank_name=excluded.rank_name,certified_rank=excluded.certified_rank,
      total_lines=excluded.total_lines,real_lines=excluded.real_lines where saved.checked_at < excluded.checked_at;
  end loop;
  return new;
end; $$;
create trigger nrc_save_closing_reviews after update of status on public.nrc_sync_jobs for each row execute function public.nrc_save_closing_reviews();
notify pgrst,'reload schema';
commit;
