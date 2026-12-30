-- Supabase SQL Editor에서 이 파일 전체를 복사해 한 번 실행하세요. 새 함수 하나만 만들고 기존 표는 바꾸지 않습니다.
-- 오류확인 > 가입자 현황의 "기록 확인"용: 사용자의 NRC 계정별로 기록이 어디까지 들어왔는지 돌려줍니다.
--  * latest_date: 그 계정의 가장 최근 기록 날짜, last_collected_at: 그 기록을 만든 마지막 수집 시각
--  * tracked_count: 표에 등록한 사람 수, recorded_count: 그 중 latest_date에 기록이 있는 사람 수
--  * missing_names: latest_date에 기록이 없는 등록 사람 이름
-- 관리자(is_app_admin)만 호출할 수 있고, 여러 번 실행해도 안전합니다.
-- 참고: 등록한 날의 기록은 없고, 등록 뒤 첫 수집이 끝난 다음 날부터 쌓입니다(RUN_052).

create or replace function public.admin_user_record_status(p_user_id uuid)
returns table(
  acct text,
  latest_date date,
  last_collected_at timestamptz,
  tracked_count integer,
  recorded_count integer,
  missing_names text[]
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_app_admin() then
    raise exception 'admin access required';
  end if;
  return query
  with accts as (
    select m.source_account_id as a from public.nrc_daily_metrics m where m.owner_id = p_user_id
    union
    select t.source_account_id from public.nrc_tracked_members t where t.owner_id = p_user_id
  ),
  latest as (
    select a.a as acct,
      (select max(m.metric_date) from public.nrc_daily_metrics m
        where m.owner_id = p_user_id and m.source_account_id = a.a) as d,
      (select max(m.snapshot_collected_at) from public.nrc_daily_metrics m
        where m.owner_id = p_user_id and m.source_account_id = a.a) as c
    from accts a
  )
  select l.acct, l.d, l.c,
    (select count(distinct t.user_id)::integer from public.nrc_tracked_members t
      where t.owner_id = p_user_id and t.source_account_id = l.acct),
    (select count(distinct t.user_id)::integer from public.nrc_tracked_members t
      where t.owner_id = p_user_id and t.source_account_id = l.acct
        and exists (select 1 from public.nrc_daily_metrics m
          where m.owner_id = p_user_id and m.source_account_id = l.acct
            and m.metric_date = l.d and m.user_id = t.user_id)),
    coalesce((select array_agg(distinct coalesce(nullif(t.user_name, ''), t.user_id))
      from public.nrc_tracked_members t
      where t.owner_id = p_user_id and t.source_account_id = l.acct
        and not exists (select 1 from public.nrc_daily_metrics m
          where m.owner_id = p_user_id and m.source_account_id = l.acct
            and m.metric_date = l.d and m.user_id = t.user_id)), '{}'::text[])
  from latest l
  order by l.acct;
end
$$;

revoke all on function public.admin_user_record_status(uuid) from public;
grant execute on function public.admin_user_record_status(uuid) to authenticated;
notify pgrst, 'reload schema';

select proname, pronargs from pg_proc where proname = 'admin_user_record_status';
