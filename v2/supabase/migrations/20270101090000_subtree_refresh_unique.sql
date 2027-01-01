-- 계보도 자동 갱신 중복 방지: 코디네이터가 둘(Render·Railway) 동시에 돌아도
-- 같은 사람·같은 기준 회원의 background 계보 작업이 두 개 생기지 않게 한다.
-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행한다. 여러 번 실행해도 안전하다.
-- 적용 전에는 refresh_subtrees의 진행 중 확인만으로 막으므로, 같은 순간의 중복 가능성이 남는다.

begin;

-- 이미 생긴 중복 대기 작업은 가장 먼저 만든 것만 남기고 나머지는 오류로 정리한다.
update public.nrc_lookup_jobs j
set status = 'ERROR',
    error = '중복 자동 갱신 작업이라 정리했습니다.',
    completed_at = now()
where j.kind = 'subtree'
  and j.background is true
  and j.status = 'QUEUED'
  and exists (
    select 1
    from public.nrc_lookup_jobs earlier
    where earlier.kind = 'subtree'
      and earlier.background is true
      and earlier.status in ('QUEUED', 'RUNNING')
      and earlier.owner_id = j.owner_id
      and earlier.target_user_id = j.target_user_id
      and (earlier.created_at, earlier.id) < (j.created_at, j.id)
  );

create unique index if not exists nrc_lookup_jobs_subtree_background_active_unique
  on public.nrc_lookup_jobs (owner_id, target_user_id)
  where kind = 'subtree'
    and background is true
    and status in ('QUEUED', 'RUNNING');

notify pgrst, 'reload schema';
commit;
-- 참고: 같은 작업이 둘 다 RUNNING인 드문 순간에 실행하면 인덱스 생성이 실패하고 전체가 되돌아간다.
-- 그때는 잠시 뒤 다시 실행하면 된다.
