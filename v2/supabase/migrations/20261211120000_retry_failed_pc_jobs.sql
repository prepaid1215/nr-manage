-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행하세요.
-- 실패한 PC 작업은 다른 등록 PC가 이어받아 최대 3대까지 시도합니다.
begin;

alter table public.nrc_sync_jobs
  add column if not exists attempt_count smallint not null default 0,
  add column if not exists failed_device_ids uuid[] not null default '{}'::uuid[];

create or replace function public.claim_cloud_sync_job(p_worker_id text)
returns setof public.nrc_sync_jobs language plpgsql security invoker set search_path=public as $$
declare v_job uuid; v_device uuid; v_owner uuid;
begin
  if p_worker_id like 'pc-pool:%' then
    v_owner:=split_part(p_worker_id,':',2)::uuid;
    v_device:=split_part(p_worker_id,':',3)::uuid;
    perform 1 from public.nrc_sync_devices where id=v_device and owner_id=v_owner and revoked_at is null for update;
    if not found then raise exception '등록 해제된 PC입니다.' using errcode='42501'; end if;
  end if;
  select j.id into v_job from public.nrc_sync_jobs j join public.nrc_cloud_credentials c
    on c.owner_id=j.owner_id and c.source_account_id=j.source_account_id
    where j.status='QUEUED'
      and (j.target_device_id is null or j.target_device_id=v_device or j.preferred_until<=now())
      and (v_device is null or not (v_device = any(coalesce(j.failed_device_ids, '{}'::uuid[]))))
    order by (j.target_device_id=v_device) desc nulls last,j.requested_at
    for update of j skip locked limit 1;
  if v_job is null then return; end if;
  return query update public.nrc_sync_jobs set status='CLAIMED',worker_type='CLOUD',
    cloud_worker_id=p_worker_id,claimed_at=now(),updated_at=now(),message='승인된 PC에 작업 배정 중'
    where id=v_job and status='QUEUED' returning *;
end; $$;
revoke all on function public.claim_cloud_sync_job(text) from public,anon,authenticated;
grant execute on function public.claim_cloud_sync_job(text) to service_role;

create or replace function public.complete_pc_sync_job(p_actor uuid,p_device uuid,p_job uuid,p_payload jsonb,p_error text)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare j public.nrc_sync_jobs; v_snapshot bigint; v_failed_devices uuid[]; v_attempts smallint; v_has_other_device boolean;
begin
  perform 1 from public.nrc_sync_devices where id=p_device and owner_id=p_actor and revoked_at is null for update;
  if not found then raise exception '등록 해제된 PC입니다.' using errcode='42501'; end if;
  select * into j from public.nrc_sync_jobs where id=p_job
    and cloud_worker_id='pc-pool:'||p_actor::text||':'||p_device::text for update;
  if not found then raise exception '이 PC에 배정된 작업이 아닙니다.' using errcode='42501'; end if;
  if j.status='SUCCESS' and j.snapshot_id is not null then return jsonb_build_object('ok',true,'alreadyCompleted',true); end if;
  if j.status<>'RUNNING' then raise exception '이미 종료된 수집 작업입니다.' using errcode='42501'; end if;
  if coalesce(p_error,'')<>'' then
    v_failed_devices := array_append(coalesce(j.failed_device_ids, '{}'::uuid[]), p_device);
    v_attempts := coalesce(j.attempt_count,0) + 1;
    select exists(
      select 1 from public.nrc_sync_devices d
      where d.owner_id=p_actor and d.revoked_at is null
        and not (d.id = any(v_failed_devices))
    ) into v_has_other_device;
    if v_has_other_device and v_attempts < 3 then
      update public.nrc_sync_jobs set status='QUEUED',attempt_count=v_attempts,failed_device_ids=v_failed_devices,
        target_device_id=null,preferred_until=null,claimed_by=null,cloud_worker_id=null,worker_type=null,
        claimed_at=null,started_at=null,completed_at=null,updated_at=now(),
        message='수집 PC에서 실패해 다른 등록 PC의 재시도를 기다리는 중',error=left(p_error,4000)
        where id=p_job;
      return jsonb_build_object('ok',true,'retryScheduled',true);
    end if;
    update public.nrc_sync_jobs set status='ERROR',attempt_count=v_attempts,failed_device_ids=v_failed_devices,
      completed_at=now(),updated_at=now(),message='등록 PC 수집 실패',error=left(p_error,4000)
      where id=p_job;
    return jsonb_build_object('ok',true,'retryScheduled',false);
  end if;
  if p_payload->>'sourceAccountId' is distinct from j.source_account_id then
    raise exception '요청 계정과 수집 결과 계정이 다릅니다.';
  end if;
  -- Old collectors must never overwrite corrected line metrics again.
  if coalesce(p_payload->>'collectorVersion','')='' or exists(
    select 1 from jsonb_array_elements(coalesce(p_payload->'members','[]'::jsonb)) m
    where coalesce((m->>'lineMetricsVersion')::integer,0)<2
  ) then raise exception '수집기 업데이트가 필요합니다. 회선 정보가 누락된 결과는 저장하지 않습니다.'; end if;
  insert into public.nrc_sync_snapshots(owner_id,source_account_id,snapshot_type,payload,collected_at)
    values(j.owner_id,j.source_account_id,'combined',p_payload,
      coalesce(nullif(p_payload->>'수집일시',''),nullif(p_payload->>'collectedAt',''),now()::text)::timestamptz)
    returning id into v_snapshot;
  update public.nrc_sync_jobs set status='SUCCESS',snapshot_id=v_snapshot,completed_at=now(),
    updated_at=now(),message='승인된 Windows PC 수집 완료',error=null where id=p_job;
  return jsonb_build_object('ok',true);
end; $$;
revoke all on function public.complete_pc_sync_job(uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.complete_pc_sync_job(uuid,uuid,uuid,jsonb,text) to service_role;

notify pgrst,'reload schema';
commit;
