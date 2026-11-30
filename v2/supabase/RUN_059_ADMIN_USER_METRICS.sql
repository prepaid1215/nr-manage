-- Supabase SQL Editor에서 이 파일 전체를 복사해 한 번 실행하세요. 여러 번 실행해도 안전합니다.
-- 오류확인 > 계보도 보기에서 가입자의 "이전 주차" 계보도를 보기 위한 관리자 전용 조회 함수입니다.
--   admin_user_metrics(가입자, 날짜, 종류): 그 가입자의 그날 일일 기록(코드별 본인매출·대실적·소실적·회선수)을 돌려줍니다.
--   종류는 'daily'(그날 저녁 기록, 마감 전) 또는 'final'(마감일 다음날 새벽 최종마감 기록, 마감 후)입니다.
-- 기록 표(nrc_daily_metrics)는 본인만 읽을 수 있어서(RLS), 관리자는 이 함수로만 다른 가입자의 기록을 읽습니다.
-- 표나 권한(RLS)은 바꾸지 않고 함수 하나만 추가합니다. RUN_053(record_kind 열)을 먼저 적용해야 합니다.

begin;

create or replace function public.admin_user_metrics(
  p_user_id uuid,
  p_metric_date date,
  p_record_kind text default 'daily'
)
returns table(
  source_account_id text,
  user_id text,
  user_name text,
  rank_name text,
  ord_pv bigint,
  max_pv bigint,
  min_pv bigint,
  real_lines integer,
  consumer_total_lines integer,
  snapshot_collected_at timestamptz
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
  select d.source_account_id, d.user_id, d.user_name, d.rank_name, d.ord_pv, d.max_pv, d.min_pv,
         d.real_lines, d.consumer_total_lines, d.snapshot_collected_at
  from public.nrc_daily_metrics d
  where d.owner_id = p_user_id
    and d.metric_date = p_metric_date
    and d.record_kind = coalesce(p_record_kind, 'daily');
end
$$;

revoke all on function public.admin_user_metrics(uuid, date, text) from public;
grant execute on function public.admin_user_metrics(uuid, date, text) to authenticated;

commit;

-- 확인: 한 줄이 나오면 적용된 것입니다.
select p.proname as function_name
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'admin_user_metrics';
