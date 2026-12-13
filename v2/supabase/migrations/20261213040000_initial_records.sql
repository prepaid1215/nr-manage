-- 최초 기록: 신규 가입자가 첫 수집을 마치면 기록 탭에 바로 표가 보이게 한다.
-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행한다. 여러 번 실행해도 안전하다(RUN_053 적용 뒤).
--
-- 규칙 (한국시간)
--  * 그 계정에 공식 일반 기록('daily', is_initial=false)이 하나도 없으면, 가장 최근 통합 수집으로
--    수집한 날짜의 일반 기록을 바로 만든다(is_initial=true). 시간대(18~24시) 규칙은 따지지 않는다.
--  * 같은 날 다시 수집하면 최초 기록을 최신 값으로 바꾼다. 공식 기록이 하나라도 생기면 더 만들지 않는다.
--  * 다음 날 06:30 이후 capture_daily_nrc_metrics가 그날 저녁(18~24시) 수집을 찾으면 최초 기록을 지우고
--    공식 기록으로 바꾼다. 저녁 수집이 없으면 최초 기록이 그대로 남는다.
--  * 통합 수집이 저장될 때마다(트리거) 자동으로 시도하고, 화면에서도 request_initial_nrc_metrics로 부를 수 있다.

begin;

alter table public.nrc_daily_metrics add column if not exists is_initial boolean not null default false;

-- 스냅샷 하나로 한 날짜·종류의 기록 줄을 넣는다(RUN_053과 같은 값 규칙).
create or replace function public.nrc_insert_metrics_from_snapshot(
  p_snapshot_id bigint, p_owner uuid, p_account text, p_collected_at timestamptz, p_payload jsonb,
  p_date date, p_kind text, p_initial boolean)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tracked jsonb := case when jsonb_typeof(p_payload->'trackedMembers') = 'array'
                          then p_payload->'trackedMembers' else '[]'::jsonb end;
  v_rows integer;
begin
  insert into public.nrc_daily_metrics(
    owner_id, source_account_id, metric_date, record_kind, user_id, user_name, rank_name,
    max_pv, min_pv, ord_pv, real_lines, consumer_total_lines,
    snapshot_id, snapshot_collected_at, is_initial)
  select
    p_owner, p_account, p_date, p_kind, m.value->>'userId',
    names.user_name,
    coalesce(nullif(m.value->>'rankNewName', ''), names.rank_name),
    coalesce(nullif(m.value->>'maxPv', '')::numeric, 0)::bigint,
    coalesce(nullif(m.value->>'minPv', '')::numeric, 0)::bigint,
    coalesce(nullif(m.value->>'ordPv', '')::numeric, 0)::bigint,
    case when coalesce((m.value->>'lineMetricsVersion')::integer, 0) >= 2
          and (m.value->'lineMetricsAvailable'->>'realLines') = 'true'
         then nullif(m.value->>'realLines', '')::numeric::integer end,
    case when coalesce((m.value->>'lineMetricsVersion')::integer, 0) >= 2
          and (m.value->'lineMetricsAvailable'->>'consumerTotalLines') = 'true'
         then nullif(m.value->>'consumerTotalLines', '')::numeric::integer end,
    p_snapshot_id, p_collected_at, p_initial
  from jsonb_array_elements((p_payload->'members') || v_tracked) m(value)
  left join (
    select distinct on (r.value->>'userId')
           r.value->>'userId' as user_id,
           r.value->>'userName' as user_name,
           r.value->>'rankName' as rank_name
    from jsonb_array_elements(coalesce(p_payload->'rstLst', '[]'::jsonb) || v_tracked) r(value)
    order by r.value->>'userId'
  ) names on names.user_id = m.value->>'userId'
  where coalesce(m.value->>'userId', '') <> ''
  on conflict do nothing;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke all on function public.nrc_insert_metrics_from_snapshot(bigint, uuid, text, timestamptz, jsonb, date, text, boolean) from public, anon, authenticated;

-- 최초 기록 만들기. 공식 일반 기록이 있으면 0을 돌려준다.
create or replace function public.capture_initial_nrc_metrics(p_owner uuid, p_account text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_snap record;
  v_date date;
begin
  if p_owner is null or coalesce(p_account, '') = '' then
    return 0;
  end if;
  if exists (
    select 1 from public.nrc_daily_metrics d
    where d.owner_id = p_owner and d.source_account_id = p_account
      and d.record_kind = 'daily' and not d.is_initial
  ) then
    return 0;
  end if;

  select s.id, s.collected_at, s.payload into v_snap
  from public.nrc_sync_snapshots s
  where s.owner_id = p_owner and s.source_account_id = p_account
    and s.snapshot_type = 'combined'
    and jsonb_typeof(s.payload->'members') = 'array'
  order by s.collected_at desc, s.id desc
  limit 1;
  if not found then
    return 0;
  end if;

  v_date := (v_snap.collected_at at time zone 'Asia/Seoul')::date;
  delete from public.nrc_daily_metrics d
  where d.owner_id = p_owner and d.source_account_id = p_account
    and d.metric_date = v_date and d.record_kind = 'daily' and d.is_initial;

  return public.nrc_insert_metrics_from_snapshot(
    v_snap.id, p_owner, p_account, v_snap.collected_at, v_snap.payload, v_date, 'daily', true);
end;
$$;

revoke all on function public.capture_initial_nrc_metrics(uuid, text) from public, anon, authenticated;
grant execute on function public.capture_initial_nrc_metrics(uuid, text) to service_role;

-- 화면(로그인 사용자)이 자기 계정만 부를 수 있는 입구.
create or replace function public.request_initial_nrc_metrics(p_account text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'login required' using errcode = '42501';
  end if;
  return public.capture_initial_nrc_metrics(auth.uid(), p_account);
end;
$$;

revoke all on function public.request_initial_nrc_metrics(text) from public, anon;
grant execute on function public.request_initial_nrc_metrics(text) to authenticated;

-- 통합 수집이 저장되면 최초 기록을 시도한다. 실패해도 수집 저장은 막지 않는다.
create or replace function public.nrc_snapshot_initial_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.snapshot_type = 'combined' and new.source_account_id is not null then
    begin
      perform public.capture_initial_nrc_metrics(new.owner_id, new.source_account_id);
    exception when others then
      raise warning '최초 기록을 만들지 못했습니다: %', sqlerrm;
    end;
  end if;
  return new;
end;
$$;

drop trigger if exists nrc_snapshot_initial_record on public.nrc_sync_snapshots;
create trigger nrc_snapshot_initial_record after insert on public.nrc_sync_snapshots
  for each row execute function public.nrc_snapshot_initial_record();

-- RUN_053의 공식 기록 함수: 최초 기록이 있는 날짜에 시간대 수집이 있으면 최초 기록을 지우고 공식 기록으로 바꾼다.
create or replace function public.capture_daily_nrc_metrics(p_date date default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date := coalesce(p_date, ((now() at time zone 'Asia/Seoul')::date - 1));
  v_end timestamptz := ((v_date + 1)::timestamp at time zone 'Asia/Seoul');  -- v_date 24:00
  v_closing boolean := extract(day from v_date) in (8, 15, 23)
                       or ((date_trunc('month', v_date::timestamp) + interval '1 month')::date - 1) = v_date;
  v_kind text;
  v_from timestamptz;
  v_to timestamptz;
  v_snap record;
  v_total integer := 0;
begin
  if auth.role() <> 'service_role' then
    raise exception 'service role required';
  end if;
  if v_end + interval '6 hours' > now() then
    raise exception '아직 기록할 수 없는 날짜입니다(다음 날 오전 6시 이후에 기록): %', v_date;
  end if;

  foreach v_kind in array array['daily', 'final'] loop
    if v_kind = 'final' and not v_closing then
      continue;
    end if;
    if v_kind = 'daily' then
      v_from := v_end - interval '6 hours';  -- v_date 18:00
      v_to := v_end;                         -- v_date 24:00
    else
      v_from := v_end;                       -- 다음 날 00:00
      v_to := v_end + interval '6 hours';    -- 다음 날 06:00
    end if;

    for v_snap in
      select distinct on (s.owner_id, s.source_account_id)
             s.id, s.owner_id, s.source_account_id, s.collected_at, s.payload
      from public.nrc_sync_snapshots s
      where s.snapshot_type = 'combined'
        and s.source_account_id is not null
        and s.collected_at >= v_from
        and s.collected_at < v_to
        and jsonb_typeof(s.payload->'members') = 'array'
      order by s.owner_id, s.source_account_id, s.collected_at desc, s.id desc
    loop
      if exists (
        select 1 from public.nrc_daily_metrics d
        where d.owner_id = v_snap.owner_id
          and d.source_account_id = v_snap.source_account_id
          and d.metric_date = v_date
          and d.record_kind = v_kind
          and not d.is_initial
      ) then
        continue;
      end if;

      delete from public.nrc_daily_metrics d
      where d.owner_id = v_snap.owner_id
        and d.source_account_id = v_snap.source_account_id
        and d.metric_date = v_date
        and d.record_kind = v_kind
        and d.is_initial;

      v_total := v_total + public.nrc_insert_metrics_from_snapshot(
        v_snap.id, v_snap.owner_id, v_snap.source_account_id, v_snap.collected_at, v_snap.payload,
        v_date, v_kind, false);
    end loop;
  end loop;

  return v_total;
end;
$$;

revoke all on function public.capture_daily_nrc_metrics(date) from public, anon, authenticated;
grant execute on function public.capture_daily_nrc_metrics(date) to service_role;

-- 이미 수집은 했지만 기록이 하나도 없는 계정(오늘 가입한 사람 등)에 최초 기록을 바로 만든다.
select public.capture_initial_nrc_metrics(a.owner_id, a.source_account_id)
from (
  select distinct s.owner_id, s.source_account_id
  from public.nrc_sync_snapshots s
  where s.snapshot_type = 'combined' and s.source_account_id is not null
    and not exists (
      select 1 from public.nrc_daily_metrics d
      where d.owner_id = s.owner_id and d.source_account_id = s.source_account_id and d.record_kind = 'daily'
    )
) a;

notify pgrst, 'reload schema';
commit;
