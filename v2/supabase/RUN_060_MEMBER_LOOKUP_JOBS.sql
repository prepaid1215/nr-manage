-- Supabase SQL Editor에서 이 파일 전체를 복사해 한 번 실행하세요. 새 표 하나만 만들며 여러 번 실행해도 안전합니다.
-- 기록 탭의 "NRC에서 찾기"(10단계 밖 회원 검색)를 수집처럼 서버 대기열 작업으로 처리하기 위한 표입니다.
-- 요청한 사람 PC에 NRC Sync가 없어도, 승인된 다른 PC가 NRC에서 찾아 결과를 이 표에 돌려줍니다.
-- 표는 Render 서버(service_role)만 읽고 씁니다. 일반 사용자 권한은 주지 않습니다(결과에 회원 실적이 들어 있으므로
-- 서버가 요청자 본인 것만 돌려줍니다).

begin;

create table if not exists public.nrc_lookup_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null,
  source_account_id text,
  pay_date text,
  status text not null default 'QUEUED' check (status in ('QUEUED', 'RUNNING', 'DONE', 'ERROR')),
  device_id uuid,
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  completed_at timestamptz
);

create index if not exists nrc_lookup_jobs_status_created on public.nrc_lookup_jobs (status, created_at);
create index if not exists nrc_lookup_jobs_owner_created on public.nrc_lookup_jobs (owner_id, created_at desc);

alter table public.nrc_lookup_jobs enable row level security;

grant select, insert, update, delete on public.nrc_lookup_jobs to service_role;

commit;

-- 확인: 한 줄이 나오면 적용된 것입니다.
select table_name from information_schema.tables
where table_schema = 'public' and table_name = 'nrc_lookup_jobs';
