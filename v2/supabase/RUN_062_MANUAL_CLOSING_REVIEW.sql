-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행하세요.
-- 설정 > 수집 > 전회차 다시 확인(지난 마감일 직급·회선 재수집) 버튼용 함수입니다.
-- 지난 마감일의 본사 전회차 확인을 사용자가 직접 다시 요청한다(예약과 같은 작업 형식, 슬롯에 manual_recheck 표시).
-- 직급 오수집 수정(수집기 20261216 이상)이 들어간 PC만 이 작업을 가져가게 한다.
begin;

create or replace function public.request_closing_review(p_account text, p_closing date)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  today date := (now() at time zone 'Asia/Seoul')::date;
  last_day integer;
  is_closing boolean;
  job uuid;
begin
  if me is null then raise insufficient_privilege; end if;
  if p_closing is null or nullif(p_account,'') is null then raise exception '계정과 마감일을 입력해 주세요.'; end if;
  last_day := extract(day from (date_trunc('month', p_closing) + interval '1 month - 1 day'))::integer;
  is_closing := extract(day from p_closing)::integer in (8, 15, 23, last_day);
  if not is_closing then raise exception '마감일(8일·15일·23일·말일)만 다시 확인할 수 있습니다.'; end if;
  -- 마감 다음 날 09:00 이후여야 본사 값이 확정된다.
  if now() < ((p_closing + 1 + time '09:00') at time zone 'Asia/Seoul') then
    raise exception '마감 다음 날 오전 9시 이후에 확인할 수 있습니다.';
  end if;
  if p_closing < today - 70 then raise exception '최근 10주 안의 마감일만 다시 확인할 수 있습니다.'; end if;
  if not exists (select 1 from public.nrc_cloud_credentials where owner_id = me and source_account_id = p_account) then
    raise exception '공유 PC 수집 승인이 저장된 NRC 계정이 아닙니다.';
  end if;
  select id into job from public.nrc_sync_jobs
    where owner_id = me and source_account_id = p_account and status in ('QUEUED','CLAIMED','RUNNING')
      and scheduled_slots @? ('$[*] ? (@.manual_recheck == true && @.closing_date == "' || p_closing::text || '")')::jsonpath
    limit 1;
  if job is not null then return job; end if;
  insert into public.nrc_sync_jobs(owner_id, source_account_id, status, message, scheduled_slots)
    values (me, p_account, 'QUEUED', '전회차 다시 확인 · 승인 PC 대기 중',
      jsonb_build_array(jsonb_build_object('label','전회차 다시 확인','at',now(),'closing_date',p_closing,'manual_recheck',true)))
    returning id into job;
  return job;
end; $$;
revoke all on function public.request_closing_review(text, date) from public, anon;
grant execute on function public.request_closing_review(text, date) to authenticated;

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
      and (not coalesce(j.scheduled_slots @? '$[*] ? (@.manual_recheck == true)',false)
           or substring(v_version from '^[0-9]{8}') >= '20261216')
    order by (j.target_device_id=v_device) desc nulls last,j.requested_at
    for update of j skip locked limit 1;
  if v_job is null then return; end if;
  return query update public.nrc_sync_jobs set status='CLAIMED',worker_type='CLOUD',
    cloud_worker_id=p_worker_id,claimed_at=now(),updated_at=now(),message='승인된 PC에 작업 배정 중'
    where id=v_job and status='QUEUED' returning *;
end; $$;
revoke all on function public.claim_cloud_sync_job(text) from public,anon,authenticated;
grant execute on function public.claim_cloud_sync_job(text) to service_role;

notify pgrst,'reload schema';
commit;
