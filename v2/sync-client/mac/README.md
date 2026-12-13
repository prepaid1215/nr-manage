# NRC Sync — macOS (맥북·맥미니)

맥은 EXE 대신 **소스 + 파이썬 가상환경**으로 설치하고 launchd로 백그라운드 실행한다. 앱 포장(.app)·Apple 서명이 필요 없다.

## 설치 / 제거 (터미널 한 줄)

```bash
curl -fsSL https://raw.githubusercontent.com/prepaid1215/nr-manage/main/v2/sync-client/mac/install.sh | bash
curl -fsSL https://raw.githubusercontent.com/prepaid1215/nr-manage/main/v2/sync-client/mac/uninstall.sh | bash
```

설치가 끝나면 관리 앱이 Chrome으로 열린다 → 설정 > 수집 PC > "수동 등록"(http://127.0.0.1:5050/setup)에서 이 맥을 등록한다. "이 PC 자동 등록" 버튼은 지금 앱에서 숨겨져 있다. 웹 앱은 맥에서 이 명령을 복사 버튼과 함께 보여 준다
(`app.js`의 `setupMacSyncGuide`, EXE 링크는 숨김).

## 구조

- 위치 `~/Library/Application Support/NRCSync` (`platform_paths.data_root`, launchd가 `NRCSYNC_HOME`을 넣는다)
  - `app/` 소스(v2/sync-client), `venv/` uv로 만든 Python 3.12, `bin/uv`, `data/` PC 등록·수집 자료, `logs/nrcsync.log`
  - `launcher.py` launchd 실행기(`mac/launcher.py` 복사본)
- LaunchAgent `~/Library/LaunchAgents/com.nrcsync.agent.plist`: 로그인 시 실행, 꺼지면 10초 뒤 다시 켠다(`KeepAlive`).
- 같은 맥에서 두 개가 뜨지 않도록 `nrcsync.lock`(fcntl)을 잡는다.
- 트레이 아이콘은 없다(`run_with_tray`가 맥에서는 서버만 켠다). 메뉴 대신 웹 앱과 `http://127.0.0.1:5050/…` 화면을 쓴다.
- 비밀 값은 macOS 키체인(keyring)에 저장한다. 처음 접근할 때 "항상 허용"을 눌러야 한다.

## 자동 업데이트 (`mac_update.py`)

- 30분마다 GitHub main의 `v2/sync-client/sync_version.py`의 `APP_RELEASE`를 본다. **EXE 게시와 상관없이** main의 소스 버전을 따른다.
  그러니 맥에 내보내려면 `APP_RELEASE`를 올려 main에 푸시한다(Windows는 EXE를 게시해야 바뀐다).
- 새 버전이면 main 압축본에서 `v2/sync-client`만 `app.new/`로 풀고 → `mac/requirements-mac.txt`가 바뀌었으면 pip 설치 →
  주요 모듈 import 확인 → 수집이 끝나기를 기다려 `app/`↔`app.new/` 교체(이전 것은 `app.prev/`) → 종료(launchd가 다시 켬).
- import 확인이 실패하면 바꾸지 않고 그 버전을 하루 동안 건너뛴다. 새 버전이 1분을 못 버티고 3번 넘게 다시 켜지면
  `launcher.py`가 `app.prev/`로 되돌린다.
- `installer/version.json`의 `"disabled": true`는 맥 업데이트도 멈춘다.

## 확인

- 테스트: `tests/test_mac_support.py`(경로, 압축 풀기, 업데이트 흐름, 되돌리기, 중복 실행 잠금).
- 실제 맥에서는 아직 실행해 보지 못했다(2026-12-13). 첫 설치 때 `logs/nrcsync.log`와 키체인 허용, Chrome 로컬 네트워크 허용을 확인한다.
