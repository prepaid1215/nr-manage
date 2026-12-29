# NRC 사업관리 프로그램

작업을 시작할 때 다음 문서를 먼저 읽는다.

1. [최신 인계 문서 — 2026-11-28 (고객 방문 지점·고객 등록 화면·내 계보도 하위 총·교육 탭 스크롤)](v2/docs/CLAUDE_CODE_HANDOFF_2026-11-28.md)
2. [인계 문서 — 2026-11-24 (기록 탭·NRC 검색·등록 회원·수집기 로그)](v2/docs/CLAUDE_CODE_HANDOFF_2026-11-24.md)
3. [인계 문서 — 2026-11-09 (추가분)](v2/docs/CLAUDE_CODE_HANDOFF_2026-11-09.md)
4. [기준 인계 문서 — 2026-11-08](v2/docs/CLAUDE_CODE_HANDOFF_2026-11-08.md)
5. [기존 작업 기록](v2/docs/HANDOFF.md)
6. 기능에 따라 `v2/docs/account-recovery.md`, `v2/docs/line-metrics.md`, `v2/docs/closing-calculator.md`, `v2/docs/record-windows.md`, `v2/docs/tracked-members.md`, `v2/docs/subtree-view.md`, `v2/docs/growth-analysis.md`

## 현재 구조

- 운영 코드는 `v2/`에 있다. 웹 화면은 프레임워크 없는 HTML/CSS/JavaScript ES modules다.
- `v2/frontend`: GitHub Pages 웹 앱.
- `v2/cloud-worker`: Render의 인증·작업 배정·결과 저장 API.
- `v2/sync-client`: 승인된 Windows PC(EXE)·맥(소스 설치, `v2/sync-client/mac/README.md`)에서 실제 NRC 수집을 실행하는 Python/Playwright 프로그램. 맥은 main의 `APP_RELEASE`를 보고 스스로 업데이트하므로, 수집기 소스를 main에 올리기 전에 테스트를 통과시킨다.
- `v2/supabase`: 운영 DB 변경 SQL, 마이그레이션, DB 검증 SQL.
- 실제 브라우저 수집은 승인된 Windows PC에서 한다. Render의 `RUN_BROWSER_WORKER`는 운영상 `false`다.

## 유지할 동작

- 수집을 요청한 현재 노트북/PC의 NRC Sync를 먼저 사용한다. 대기 중 15초 안에 응답하지 않으면 다른 승인 PC로 넘긴다.
- 일반 사용자는 본인 PC, 관리자는 전체 PC를 등록 해제·다시 등록할 수 있다. 해제 기록을 물리 삭제해 자동 재등록을 허용하면 안 된다.
- 회선의 실제 `0`과 수집되지 않은 값을 구분한다. 구버전 수집 결과로 정상 회선 값을 덮어쓰면 안 된다.
- 마감 계산 박스에는 서브1·서브2와 실회선을 표시한다. 대실적·소실적 계산 자체는 내부에서 계속 사용한다.
- 계보도 박스의 연결선 위 "하위 총 ○○"(이 박스 아래 전체 실적 합계)는 실적 > 추천제외 탭(`closing-lab.js`)과 내 계보도(`box-tree.js`의 `edgeTotals` 옵션, `custom-tree.js`에서만 켬)에 표시한다. 맨 위 박스에는 붙이지 않는다.
- 교육 탭은 가이드 원본(`education/index.html`, 파일은 고치지 않음)을 iframe으로 넣는다. 안쪽 스크롤 없이 바깥 페이지 스크롤 하나만 쓰도록 `education.js`의 `autoSize`가 iframe 높이를 내용 길이에 맞추고, 원본의 `scrollTo`·`scrollY`를 바깥 페이지 기준으로 바꾼다. 원본의 팝업(이미지 확대·편집)은 iframe 화면 가운데에 뜨므로 열려 있는 동안만 iframe을 화면 높이로 줄이고 닫으면 되돌린다. 원본에 `100vh`를 쓰는 CSS가 늘면 높이가 계속 커지니 `.layout{min-height:0}`처럼 덮어쓴다.
- 추천제외 탭 박스의 "소실적 목표 ○ 만" 칸(`closing-lab.js`의 `boxGoals`, `goalSale`): 값을 넣으면 그 박스의 소실적(작은 쪽 서브 라인)이 목표가 되도록 부족분을 그 라인 아래 코드들에 나눠 넣고(`applyGoal`, 추천과 같은 `planSelectiveSplit`; 박스 본인 매출 칸이 아님) 위쪽을 다시 계산한다. 목표를 바꾸면 전에 넣은 몫(`goalPlaced`)을 빼고 다시 계산한다. 매출(NV)을 직접 고치면 목표 연동은 꺼지고, 목표는 이 브라우저에 저장한다.
- 기록 탭 "NRC에서 찾기"(`app.js`의 `lookupMemberOnPc`, `lookup-queue.js`)는 먼저 서버 대기열(`/lookup/request`, `cloud-worker/lookup_jobs.py`, RUN_060)에 작업을 만들어 승인된 최신 수집기 PC(`collectorVersion` 20261130 이상)가 대신 찾게 하고, 그런 PC가 없으면(`NO_LOOKUP_PC`) 이 PC의 NRC Sync 직접 호출(`lookupMemberLocal`)로 되돌아간다. 이 되돌아가기를 없애면 새 수집기가 배포되기 전에 찾기가 멈춘다. `cloud-worker/Dockerfile`은 파일을 하나씩 `COPY`하므로 서버 모듈을 추가하면 줄도 추가한다.
- 내 계보도 "사람별 계보도 (아래 10단계)"(`subtree-view.js`, `v2/docs/subtree-view.md`): 산하 회원 한 명을 기준으로 NRC 계보 10단계를 서버 대기열 `kind='subtree'` 작업으로 가져온다. 수집기 20261213 이상만 처리하고 PC 직접 호출로 되돌아가지 않는다. 결과는 서버 `nrc_subtree_views`(20261213090000_subtree_views.sql, 수집 PC가 작업을 끝내면 Render가 저장)와 브라우저(`nrc.subtree.views.<id>`, 최근 30개)에 두고 `syncViewsFromServer`로 합친다. Render가 한국시간 7시 이후 하루 한 번 20시간 넘은 계보를 `background=true` 작업으로 다시 가져오게 한다(`refresh_subtrees`). 수집기(20261213-session-1)는 찾기·계보 작업이 이어지면 NRC 로그인을 2분간 재사용한다(`scraper.NrcSession`). 기록 탭에서 사람을 추가·등록하면 `enqueueSubtrees`(앱 전체 대기열, 한 명씩, 오늘 이미 가져온 사람은 건너뜀)가 그 사람들의 계보도를 차례로 가져오고, 카드는 "전체 펼쳐 보기"로 기록 탭 순서대로 모두 쌓아 보여 준다(박스를 누르면 그 계보를 크게). "기록 탭 사람들 계보도 가져오기" 버튼은 기록 탭 사람 전체를 대기열에 넣는다. 진행은 `nrc-subtree-queue` 이벤트로 알린다.
- 계보도 Shift+마우스 휠 확대·축소(`tree-zoom.js`, `app.js`가 한 번 설치): 맥은 Shift+휠을 가로 스크롤로 바꾸며 `shiftKey`가 빠질 수 있어 Shift 누름을 keydown/keyup으로 따로 기억한다. 트랙패드 핀치(Ctrl+휠)도 계보도 위에서는 확대·축소다. 확대·축소는 커서 아래 박스(`data-member`, 다시 그려지면 같은 번호로 다시 찾음)가 제자리에 오도록 계보도 칸을, 모자라면 페이지를 스크롤한다. `.pannable-tree`·`.box-tree`·`.family-tree` 위에서 Shift+휠이면 같은 카드(`.card`·`dialog`) 안의 − / ＋ 버튼(`data-cl/ct/mc/st-zoom`, `#boxZoom*`·`#treeZoom*`·`#adminZoom*`)을 대신 눌러 각 화면의 확대 상태와 맞춘다. 버튼이 없는 계보도(실적 탭 작은 계보도)는 직접 zoom. 새 계보도 화면에 확대 버튼을 만들면 이 선택자에 추가한다.
- 기록 탭 성장 분석·매출 변화 색상·회선 유지 판정(`growth-logic.js`·`growth-view.js`, `v2/docs/growth-analysis.md`): 파트너 매출 기록실의 규칙을 그대로 옮겼다. 월합계는 네 번 최종마감이 모두 있어야 나오고, 부분 합계를 완성된 합계로 보이지 않는다. 미리보기·미수집 값은 비교·판정하지 않는다.
- 오류확인 > 계보도 보기(`admin.js`): 계보도 위 주차 막대(◀ N주차 ▶, 마감 전/후)로 이전 주차를 본다. 최신 계보 구조에 그 주차 기록의 값을 입히며, 관리자 전용 RPC `admin_user_metrics`(RUN_059)로 다른 가입자의 `nrc_daily_metrics`를 읽는다. 기록이 없는 주차는 "기록이 없습니다"로 나온다.
- 기록 탭 날짜별 표: 사람 탭을 끌거나 선택한 탭의 ◀▶로 순서를 바꾸고(`records-logic.js`의 `moveCode`·`dropCode`) 순서는 계정별로 이 브라우저에 저장한다(`nrc.records.tabs.<계정>`). PC(1000px 이상)에서는 `.rc-wrap`이 카드 폭 안에서 가로·세로로 스크롤한다(12/29 변경, `overflow:auto; max-height:calc(100vh - 150px)`; 사람이 많아 표가 카드 밖으로 넘치던 문제). 머리글·날짜 열의 `position:sticky`는 이 상자 안에서 붙으니, `.rc-wrap`과 표 사이에 다른 `overflow` 요소를 끼우지 않는다. 날짜 열은 내용 폭만 쓴다. 새 규칙(11/23 이후) 최종마감 줄의 설명은 "N차(마감)"이다.
- 회원번호 화면 표시: NRC처럼 앞자리를 `*`로 가린다(2893496 → `*893496`, `member-no.js`의 `maskNo`). 화면 글자만 바꾸고 `data-` 속성·조회·저장·CSV에는 원래 번호를 쓴다. 검색(`matchPeople`)은 `*893496`·`893496`·`2893496` 모두 받는다. 새 화면에서 회원번호를 보여 줄 때도 `maskNo`를 쓴다.
- 기록 탭 날짜별 표의 `+`(사람 추가) 상자는 입력칸 하나다(`#rcAddNames`, 이름을 쉼표·줄바꿈으로 여러 명). `records-logic.js`의 `resolveNames`가 이름을 나눠 ① 기록 목록에 한 명이면 바로 탭 추가 ② 이미 가져온 하위 계보(`nrc.subtree.views.<id>`)에 한 명이면 NRC 없이 바로 `nrc_tracked_members` 등록 ③ 나머지는 NRC 이름 찾기(`lookupMember`, 한 명씩 30초~1분)로 한 사람이면 등록한다. 동명이인(기록 목록·가져온 하위·NRC 모두)은 노란 상자(`renderPick`)에 회원번호(*893496)·직급·단계·후원인으로 보여 주고 눌러서 고르게 하며(NRC 일치가 너무 많아 일부만 받은 경우만 결과 카드), 못 찾은·남은 이름은 입력칸에 남긴다. 아래 칩(기록에 있지만 탭에 없는 사람)을 누르면 이름이 칸에 들어간다. 접힌 "하위 계보에서 골라 등록"(`<details id="rcSubDetails">`)은 기준 회원 아래 10단계를 `fetchSubtree`(서버 대기열 `kind='subtree'`, 로그인 1회, 수집기 20261213 이상)로 가져와 `subtreeGroups`로 묶어 체크해서 한 번에 등록한다(`registerGroups`). 가져온 계보는 내 계보도 "사람별 계보도"와 같은 저장소(최근 30개)에 넣는다. 등록 코드는 수집기 한도(150개)를 넘지 않게 막는다.
- 기록 탭 라인 탭(매출 기록실의 "김주하 2" 구역): 사람 탭을 고르면 "서브1 라인·서브2 라인" 버튼이 나오고(`openLine`), 그 서브코드 바로 아래 두 사람(`records-logic.js`의 `lineChildren`, 최신 수집 스냅샷 rstLst의 ppId·abPos, 없으면 가져온 하위 계보)을 두 칸으로 보여 주는 탭 `L:<서브코드>`(이름 "김주하 2")을 연다. 두 사람의 총실적이 그 서브코드의 대실적·소실적 라인이다. 두 사람이 매일 기록에 없으면(10단계 밖) 단독 코드로 `nrc_tracked_members`에 등록한다. 라인 정의는 계정별로 이 브라우저에 저장(`nrc.records.lines.<계정>`).
- 마감 > 월 마감매출: 빈 칸을 기록 탭의 내 서브1·서브2(프로필 회원번호 +1, +2)의 총실적으로 자동으로 채운다(`finance.js`의 `autoFillFromRecords`). 자동매출은 마감일 당일 저녁 기록(마감 전), 마감매출은 최종마감 기록(마감 후)이고, 이미 저장한 값은 덮어쓰지 않으며 "전체 저장"을 눌러야 저장된다. 저장 위치는 첫째 칸(`*_a`)=서브1, 둘째 칸(`*_b`)=서브2이고, 칸 이름의 대실적·소실적은 두 값을 비교해 붙인다(서브코드 표시 방식은 `closingLabelStyle`로 이 브라우저에 저장).
- 주차: 한 달은 항상 4주차이고 마감일(8·15·23일·말일)이 주차의 끝이다(1주차 1~8일, 2주차 9~15일, 3주차 16~23일, 4주차 24일~말일). 지난 주차 값은 `records-logic.js`의 `weekAt`(주차 이동)·`weekSummaries`·`weekDashboard`가 만든다. "마감 전" = 마감일 당일 저녁 기록, "마감 후" = 최종마감 기록(2026-11-23 이전 마감일은 다음 날 기록). 대실적·소실적은 내 서브1·서브2 총실적을 비교한 큰 값·작은 값이다.
- 기록 탭의 "주차별 보기"와 홈 "NRC 매출 대시보드"의 주차 이동(◀ ▶, 마감 전/후)이 이 값을 쓴다. 이번 주차는 최신 수집값을 그대로 보여 주고, 지난 주차는 기록(`nrc_daily_metrics`)에 있는 항목만 보여 준다(인증직급·실인증회선·KT/LG·조직 현황은 기록하지 않아 "-"). 기록은 지우지 않고 계속 보관하며 12개월 전까지 볼 수 있다. 삭제 기능을 만들지 않는다.
- 홈 "오늘 현황" 카드 색은 `app.css`의 `#content.home-view .hero`가 정하는 값이 `theme.css`를 덮어쓰므로, 색을 바꿀 때는 `theme.css`에서 같은 선택자(`#content.home-view .hero`)로 지정한다. 지금은 어두운 남색에서 파란색으로 가는 그라데이션이다.
- 고객 탭의 `+ 고객 등록` 버튼(`#customerAdd`)은 접히는 "고객 관리" 박스 밖, "내 고객·공유 고객·알림 대상만" 탭 줄 오른쪽 끝에 항상 보인다. 신규개통양도·재구매양도·엑셀 가져오기·양식 다운로드는 접힌 박스 안에 둔다. 다른 사람 고객을 읽기 전용으로 볼 때는 탭 줄과 함께 숨긴다.
- 설정 > 수집 "전회차 다시 확인"(`app.js`의 `runClosingReview`, RUN_062 `request_closing_review`): 지난 마감일(8·15·23·말일, 마감 다음 날 09:00 이후·최근 70일)의 본사 전회차 직급·회선을 승인 PC가 다시 확인한다. 예약과 같은 작업 형식(`scheduled_slots`의 `closing_date`)에 `manual_recheck:true`를 붙이고, 수집기 20261216 이상만 가져간다(`claim_cloud_sync_job`). 본인 직급은 메인 화면이 아니라 같은 마감차수의 하위마감매출 값으로 확정한다(`scraper.add_closing_sub_ranks`, 메인 화면 직급은 주차를 넘겨도 늦게 갱신돼 이번 주 값(GD)이 저장된 적이 있다). 마감 폼에 이미 저장한 직급 칸은 덮어쓰지 않는다.
- 수당시뮬(`allowance-sim.js`, 계산 `allowance-sim-logic.js`, 테스트 `tests/allowance-sim.test.mjs`): 관리자 전용 메뉴(`adminOnlyMenus`). 가상 계보도(박스마다 직급·인증직급·본인 NV·신규/유지·마감 시나리오)에 프리셋(80/80=대·소 각 80만 NV, 160/160, 300/300, 하프루비=대·소 각 150만 NV)을 적용해 부족분을 큰 쪽·작은 쪽 라인에 마감 규칙(1,000원 단위·1,000원=810NV·최소 1만 원)대로 채우고, 수당은 `closing-allowance.js`의 `estimateSales`·`estimateRank`를 그대로 쓴다. 실제 회원 데이터와 연결하지 않고 이 브라우저(`nrc.allowanceSim.v1`)에만 저장한다.

## 개발·배포 주의사항

- 먼저 `git status`와 최근 커밋을 확인하고 사용자 변경을 보존한다.
- 운영 DB에는 RUN_046~RUN_058 변경이 모두 적용돼 있다(11/28 확인). RUN_059(관리자 이전 주차 계보도)도 적용돼 동작하는 것으로 보이나 사용자 확인은 아직 못 받았다. 전체 SQL 재실행이나 DB 초기화를 하지 않는다.
- RUN 번호는 파일 이름으로 겹치지 않게 쓴다. 새 SQL은 저장소의 가장 큰 번호 다음 번호로 만든다(RUN_055가 두 파일에 쓰여 RUN_058로 바꾼 적이 있다).
- 고객 등록의 "방문 지점"(`customers.visit_branch`, RUN_058)은 개통방법이 "지점방문"일 때만 보인다. 후보 목록은 BP FINDER+(`https://bp-finder.vercel.app/data/centers.json`)의 센터명이며 브라우저에 계속 저장하고 뒤에서 갱신한다. 규칙은 `v2/frontend/js/customer-visit.js`, 테스트는 `v2/frontend/tests/customer-visit.test.mjs`다. 열이 없는 DB에서는 메모 끝에 "방문 지점: ○○"으로 저장한다.
- 새 표를 만들면 `authenticated`뿐 아니라 Render 서버가 쓰는 `service_role`에도 GRANT한다(빠뜨리면 서버가 오류를 삼켜 기능이 조용히 안 된다).
- 프런트엔드 변경 시 실제 수정 모듈의 import `?v=`와 `index.html`의 앱 버전을 함께 갱신한다. 같은 `?v=` 값으로 내용만 바꾸면 브라우저가 옛 파일을 쓰니 반드시 올린다.
- Windows EXE는 `requirements-build.txt`로 만든 별도 환경에서 `build_release.py`로 빌드한다. 후보 파일의 Defender 검사와 해시 검증 후 동일한 파일만 게시한다.
- 이전 EXE에 실제 Defender 탐지가 있었다. 격리 복원·백신 예외 추가·보호 해제는 하지 않는다.
- 계정 비밀번호, 갱신 토큰, service-role 키, 암호화 키를 소스·문서·로그에 넣지 않는다. 기존 암호화 키를 재생성하면 저장된 승인정보를 복호화하지 못할 수 있다.
- 사용자에게 특정 PC 해제를 요청받기 전에는 실제 등록 PC를 임의로 해제하지 않는다.

테스트와 배포 절차, 현재 버전·알려진 제한은 최신 인계 문서에 있다.
