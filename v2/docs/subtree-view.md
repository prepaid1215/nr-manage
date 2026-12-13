# 내 계보도 — 10단계 밖 하위 보기 (2026-12-13)

NRC 계보도 화면은 "회원명"에 산하 회원을 넣고 검색하면 그 회원을 맨 위에 두고 10단계를 보여 준다(상위라인검색은 본인까지만).
매일 수집은 나를 기준으로 10단계까지만 가져오므로, 더 깊은 조직을 보려고 이 동작을 앱에 넣었다. 상위라인 보기는 넣지 않았다.

## 흐름

1. 내 계보도 탭 아래 "10단계 밖 하위 보기" 카드(`frontend/js/subtree-view.js`)에서 이름을 넣고 [NRC에서 찾기]
   — 기록 탭과 같은 `lookupMemberOnPc`(이름 찾기 대기열, 옛 PC 직접 호출 되돌아가기 포함).
2. 찾은 코드 중 하나를 [이 사람 기준으로 보기] → `app.js`의 `fetchSubtreeOnPc`가 `/lookup/request`에
   `{kind:"subtree", userId, rankCd, name}`을 보낸다. 되돌아가기 없음.
3. 서버(`cloud-worker/lookup_jobs.py`)는 `nrc_lookup_jobs`에 `kind='subtree'`, `target_user_id`, `target_rank_cd`로 넣고
   수집기 버전 `20261213` 이상만 집게 한다(`SUBTREE_MIN_COLLECTOR`). 그런 PC가 켜져 있지 않으면 `NO_SUBTREE_PC`(409).
   실행 제한은 420초(`SUBTREE_RUN_SECONDS`), 이름 찾기는 그대로 240초.
4. 수집기(`sync-client/scraper.py`의 `run_subtree_lookup`)는 계보도 화면의 숨은 칸 `schUserId`/`schRankCd`/`schUserName`/`schDepth`를
   채우고 `goSearch()`를 불러 `osRankBoxFamTreeData.json` 응답을 그대로 읽는다(회원검색 팝업이 하는 일과 같다). 실패하면 같은 칸 이름으로
   JSON을 직접 부른다. 응답에 기준 회원이 없으면 오류. 매출은 위 단계부터 최대 200명·150초까지 `osPersonallySales.json`으로 읽는다.
5. 결과 `{kind, rootId, rootName, payDate, rstLst, members, total, salesCount}`를 화면이 박스 계보도(`boxTreeHtml`)로 그린다.
   박스를 누르면 그 안에서 기준을 옮기고, 매출을 못 읽은 박스에는 "매출 미수집"을 붙인다.
   결과는 이 브라우저에만 최근 5개 저장한다(`nrc.subtree.views.<사용자>`).

## 배포 순서

- SQL `supabase/migrations/20261213070000_subtree_lookup_jobs.sql` → Render 서버 → 웹. 어느 순서여도 이름 찾기는 영향 없다.
  SQL 전에는 기준 계보 요청만 서버 오류가 난다.
- 수집기 EXE(`COLLECTOR_VERSION = "20261213-subtree-1"`)를 Windows에서 빌드·게시해야 실제로 동작한다. 그 전에는 화면이
  "NRC Sync를 최신 버전으로 업데이트" 안내를 보여 준다.
- NRC 쪽 칸 이름(`schUserId` 등)은 계보도 화면의 회원검색 링크(`popupMemberSearch('schUserId:userId|schRankCd:rankCd|…')`)에서 확인했다.
  실제 NRC로는 아직 실행해 보지 못했으니, 첫 실행 때 수집기 로그의 "기준 회원 계보(화면 검색) 실패"를 확인한다.

## 2026-12-13 추가: 서버 보관·매일 자동 갱신·로그인 재사용

- SQL `v2/supabase/migrations/20261213090000_subtree_views.sql`: `nrc_subtree_views`(사람별 계보도 보관, 본인만 읽기·쓰기·지우기, service_role GRANT)와 `nrc_lookup_jobs.background` 열.
- 저장: 수집 PC가 `kind='subtree'` 작업을 끝내면 `lookup_jobs.worker_lookup_complete`가 `subtree_view_row`로 `nrc_subtree_views`에 upsert한다(표가 없으면 건너뜀).
- 화면: `subtree-view.js`의 `syncViewsFromServer`가 서버 것과 브라우저 것을 합쳐(같은 사람은 더 최근 것, 최대 30개) 브라우저에도 저장하고, 브라우저에만 있던 것은 올린다. 카드의 ×는 서버에서도 지운다. 기록 탭도 열 때 한 번 합친다.
- 매일 자동 갱신: Render `cloud_service.refresh_subtrees_once_per_day`(한국시간 7시 이후 하루 한 번) → `lookup_jobs.refresh_subtrees`가 `auto_refresh` 켜진 계보 중 20시간 넘은 것을 `background=true` 계보 작업으로 만든다(한 사람당 하루 40개, 이미 대기·진행 중인 것 제외). background 작업은 12시간까지 기다리고, 사람이 요청한 작업보다 뒤에 배정되며, 사람이 요청할 수 있는 동시 작업 수에서 빠진다. 12시간 넘게 대기했거나 진행이 멈춘 background 작업은 ERROR로 정리한다.
- 로그인 재사용(수집기 `20261213-session-1`, APP_RELEASE 2026121302): `scraper.NrcSession`이 찾기·계보 작업 사이 2분 동안 로그인된 브라우저를 열어 두고 같은 NRC 계정이면 이어 쓴다. 이어 쓰던 화면에서 실패하면 한 번 새로 로그인해 다시 한다(ValueError는 재시도 안 함). 열어 둔 동안은 다음 작업을 2초마다 확인하고, 매출 수집 작업을 받으면 닫는다.
