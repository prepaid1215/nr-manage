# 작업 중: "NRC에서 찾기"를 서버 대기열 작업으로 바꾸기 (미완성, 커밋 전)

2026-11-30 사무실에서 시작, 집 컴퓨터에서 이어서 진행하기 위한 메모. 완료되면 이 파일은 지운다.

## 왜
기록 탭의 "NRC에서 찾기"는 브라우저가 요청자 본인 PC의 `127.0.0.1:5050`(NRC Sync)에 직접 묻는다.
Sync가 없거나 Chrome이 로컬 접근을 막으면 "연결할 수 없습니다"가 뜬다(겸주 사장님 사례).
일반 수집처럼 서버 대기열에 작업을 만들고, 승인된 아무 PC가 처리해 결과를 돌려주게 바꾼다.

## 설계
- 표 `nrc_lookup_jobs`(RUN_060). 상태 QUEUED → RUNNING → DONE/ERROR. Render(service_role)만 읽고 쓴다.
- 서버 엔드포인트(`cloud-worker/lookup_jobs.py`, Flask 블루프린트):
  - `POST /lookup/request` (요청자): 이름·계정 확인 → 최신 버전 수집 PC가 켜져 있는지 확인(없으면 409 `NO_LOOKUP_PC`) → 작업 생성
  - `GET /lookup/status?id=` (요청자): 상태·결과. QUEUED 120초/RUNNING 240초 넘으면 ERROR 처리
  - `POST /worker/lookup/claim` (PC): 가장 오래된 QUEUED를 조건부 갱신으로 집고 NRC 승인 계정 정보를 함께 준다. 요청자 본인 PC가 켜져 있으면 처음 15초는 다른 PC가 건너뜀
  - `POST /worker/lookup/complete` (PC): 집어간 PC의 RUNNING 작업만 DONE/ERROR로 바꿈
- 처리 가능한 수집기 버전 기준: `collectorVersion`이 `20261130` 이상(날짜 접두어 비교).

## 지금까지 한 것 (파일만 만들었고 커밋·푸시 안 함)
- [x] `v2/supabase/RUN_060_MEMBER_LOOKUP_JOBS.sql` (운영 DB에는 아직 실행하지 않음)
- [x] `v2/cloud-worker/lookup_jobs.py` (블루프린트만 만들고 `cloud_service.py`에는 아직 등록하지 않음)

## 남은 것
1. `cloud_service.py`에 등록: `app.register_blueprint(create_lookup_blueprint({...}))` — 필요한 함수 7개(`user_from_request`, `auth_status`=`_auth_status`, `admin_request`, `owned_device`, `load_credentials`, `is_online`=`_is_online`, `wake`=`lambda: _wake_event.set()`)를 `owned_device` 등이 정의된 뒤(파일 아래쪽)에서 넘긴다. CORS의 `Access-Control-Allow-Methods`는 이미 GET/POST 포함.
2. 수집기 `v2/sync-client/queue_worker.py`: `worker_loop`에서 `claim_job()` 전에 `/worker/lookup/claim`을 호출하고, 작업이 있으면 `run_member_lookup(name, loginId, password, payDate)`를 돌려 `/worker/lookup/complete`로 `result` 또는 `error`를 올린다(`ACTIVITY.activity()` 안에서). `sync_version.py`의 `COLLECTOR_VERSION`을 `20261130-lookup-1`로, `APP_RELEASE`를 `2026113001`로 올린다.
3. 프런트 `v2/frontend/js/app.js`의 `lookupMemberOnPc`: 먼저 `cloudApi("/lookup/request")`로 작업을 만들고 `/lookup/status`를 2초 간격(최대 약 3분)으로 확인한다. `NO_LOOKUP_PC`이면 지금의 로컬 직접 호출(`127.0.0.1:5050`)로 되돌아간다(새 수집기가 배포되기 전까지의 과도기). 진행 중 문구("수집 PC가 찾는 중...")를 `records.js`의 `rcLookupStatus`에 표시. `?v=` 올리기.
4. 테스트: `cloud-worker/tests`에 요청·집기·완료 흐름(가짜 `admin_request`), `sync-client/tests`에 워커 처리, 프런트는 폴링 로직 단위 테스트.
5. 배포 순서: RUN_060 실행 → Render 배포(푸시) → 수집기 새 EXE 빌드·Defender 검사·해시 검증 후 게시(CLAUDE.md의 EXE 절차) → 승인 PC들이 업데이트되면 동작.
6. 문서: `CLAUDE.md`와 인계 문서에 반영.

## 주의
- 새 표는 `service_role`에 GRANT(이미 SQL에 있음). 운영 DB 전체 SQL 재실행 금지.
- 새 EXE가 게시되기 전에는 서버 요청이 `NO_LOOKUP_PC`로 끝나므로 프런트는 반드시 로컬 직접 호출로 되돌아가야 한다.
- 비밀번호·토큰을 로그나 문서에 넣지 않는다. 찾기 작업에는 계정 정보가 저장되지 않고 claim 응답으로만 전달된다.
