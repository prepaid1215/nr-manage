-- 사람별 계보도(아래 10단계)를 서버에 보관하고, 매일 자동으로 다시 가져온다.
-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행한다. 여러 번 실행해도 안전하다.
--
-- nrc_subtree_views: 회원 한 명을 기준으로 가져온 NRC 계보(rst_lst)와 회원별 매출(members).
--   수집 PC가 계보 작업(nrc_lookup_jobs kind='subtree')을 끝내면 Render 서버가 저장한다.
--   웹 화면은 자기 것만 읽고 지울 수 있다(브라우저에만 있던 계보를 올릴 때 쓰기도 허용).
--   auto_refresh가 켜진 계보는 서버가 하루 한 번(한국시간 7시 이후) 다시 가져오는 작업을 만든다.
-- nrc_lookup_jobs.background: 서버가 만든 자동 갱신 작업. 사람이 기다리는 찾기보다 뒤에 처리하고,
--   대기 시간을 길게(12시간) 준다. 사람이 요청할 수 있는 동시 작업 수 계산에서는 빠진다.

begin;

create table if not exists public.nrc_subtree_views (
  owner_id uuid not null references auth.users(id) on delete cascade,
  source_account_id text not null default '',
  root_id text not null,
  root_name text,
  rank_cd text,
  pay_date text,
  total integer,
  sales_count integer,
  rst_lst jsonb not null default '[]'::jsonb,
  members jsonb not null default '[]'::jsonb,
  fetched_at timestamptz not null default now(),
  auto_refresh boolean not null default true,
  primary key (owner_id, source_account_id, root_id)
);

create index if not exists nrc_subtree_views_refresh_idx
  on public.nrc_subtree_views (auto_refresh, fetched_at);

alter table public.nrc_subtree_views enable row level security;

drop policy if exists nrc_subtree_views_select_own on public.nrc_subtree_views;
create policy nrc_subtree_views_select_own on public.nrc_subtree_views
  for select to authenticated using (owner_id = auth.uid());

drop policy if exists nrc_subtree_views_insert_own on public.nrc_subtree_views;
create policy nrc_subtree_views_insert_own on public.nrc_subtree_views
  for insert to authenticated with check (owner_id = auth.uid());

drop policy if exists nrc_subtree_views_update_own on public.nrc_subtree_views;
create policy nrc_subtree_views_update_own on public.nrc_subtree_views
  for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists nrc_subtree_views_delete_own on public.nrc_subtree_views;
create policy nrc_subtree_views_delete_own on public.nrc_subtree_views
  for delete to authenticated using (owner_id = auth.uid());

grant select, insert, update, delete on public.nrc_subtree_views to authenticated;
grant select, insert, update, delete on public.nrc_subtree_views to service_role;

alter table public.nrc_lookup_jobs add column if not exists background boolean not null default false;
grant select, insert, update, delete on public.nrc_lookup_jobs to service_role;

notify pgrst, 'reload schema';
commit;
