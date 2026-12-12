begin;
alter table public.nrc_closing_reviews add column sub_ranks jsonb not null default '[]'::jsonb;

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
           or substring(v_version from '^[0-9]{8}') > '20261212'
           or substring(v_version from '^20261212-closing-([0-9]+)$')::numeric >= 3)
    order by (j.target_device_id=v_device) desc nulls last,j.requested_at
    for update of j skip locked limit 1;
  if v_job is null then return; end if;
  return query update public.nrc_sync_jobs set status='CLAIMED',worker_type='CLOUD',
    cloud_worker_id=p_worker_id,claimed_at=now(),updated_at=now(),message='승인된 PC에 작업 배정 중'
    where id=v_job and status='QUEUED' returning *;
end; $$;
create or replace function public.nrc_save_closing_reviews() returns trigger language plpgsql set search_path=public as $$
declare payload jsonb; member_no text; closing date; review jsonb; checked timestamptz; subs jsonb;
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
    subs := review->'subRanks';
    if subs is not null then
      if jsonb_typeof(subs) <> 'array' or jsonb_array_length(subs)>2 then
        raise exception '전회차 서브 직급 목록이 올바르지 않습니다.';
      end if;
      if exists (select 1 from jsonb_array_elements(subs) s
          where coalesce(s->>'memberNo','') not in ((member_no::bigint+1)::text,(member_no::bigint+2)::text)
             or coalesce(s->>'rank','') !~ '^(회원|[A-Z]{1,5})$'
             or coalesce(s->>'certified','') !~ '^(회원|[A-Z]{1,5})$')
        or (select count(distinct s->>'memberNo') from jsonb_array_elements(subs) s) <> jsonb_array_length(subs) then
        raise exception '전회차 서브 회원번호 또는 직급이 올바르지 않습니다.';
      end if;
    end if;
    insert into public.nrc_closing_reviews as saved
      (owner_id,source_account_id,member_no,closing_date,checked_at,rank_name,certified_rank,total_lines,real_lines,sub_ranks)
      values(new.owner_id,new.source_account_id,member_no,closing,
      checked,review->>'rank',review->>'certified',(review->>'totalLines')::integer,(review->>'realLines')::integer,coalesce(subs,'[]'::jsonb))
    on conflict(owner_id,source_account_id,closing_date) do update set
      member_no=excluded.member_no,checked_at=excluded.checked_at,rank_name=excluded.rank_name,certified_rank=excluded.certified_rank,
      sub_ranks=case when subs is null then saved.sub_ranks else excluded.sub_ranks end,
      total_lines=excluded.total_lines,real_lines=excluded.real_lines where saved.checked_at < excluded.checked_at;
  end loop;
  return new;
end; $$;
notify pgrst,'reload schema';
commit;
