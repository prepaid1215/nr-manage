-- 내 계보도 "10단계 밖 하위 보기": 산하 회원 한 명을 기준으로 NRC 계보를 가져오는 작업을
-- 기존 회원 찾기 대기열(nrc_lookup_jobs, RUN_060)에 새 종류로 넣는다.
-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행한다. 여러 번 실행해도 안전하다.
--   kind           'member'(이름으로 찾기, 기존) / 'subtree'(기준 회원 계보)
--   target_user_id 기준 회원번호(숫자), target_rank_cd 기준 회원 직급코드

begin;

alter table public.nrc_lookup_jobs add column if not exists kind text not null default 'member';
alter table public.nrc_lookup_jobs add column if not exists target_user_id text;
alter table public.nrc_lookup_jobs add column if not exists target_rank_cd text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.nrc_lookup_jobs'::regclass and conname = 'nrc_lookup_jobs_kind_check'
  ) then
    alter table public.nrc_lookup_jobs
      add constraint nrc_lookup_jobs_kind_check check (kind in ('member', 'subtree'));
  end if;
end $$;

grant select, insert, update, delete on public.nrc_lookup_jobs to service_role;

notify pgrst, 'reload schema';
commit;
