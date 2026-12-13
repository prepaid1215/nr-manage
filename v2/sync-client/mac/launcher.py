"""맥 NRC Sync 실행기. launchd(com.nrcsync.agent)가 이 파일을 실행한다.

설치 폴더(NRCSYNC_HOME, 기본 ~/Library/Application Support/NRCSync)의 app/api.py를 venv 파이썬으로 실행한다.
자동 업데이트 직후 새 버전이 1분도 못 버티고 BOOT_LIMIT번 넘게 다시 켜지면, 이전 버전(app.prev/)으로 되돌리고
그 버전은 하루 동안 다시 받지 않게 표시한다(mac_update.py가 읽는다).
이 파일은 설치 폴더 바로 아래에 복사되어 쓰이므로 app/의 다른 모듈을 import하지 않는다.
"""

import json
import os
import sys
import time
from pathlib import Path

BOOT_LIMIT = 3


def main():
    root = Path(os.environ.get("NRCSYNC_HOME") or Path.home() / "Library" / "Application Support" / "NRCSync")
    state_path = root / "update-state.json"
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        state = {}

    if state.get("pendingRelease"):
        state["boots"] = int(state.get("boots") or 0) + 1
        previous = root / "app.prev"
        if state["boots"] > BOOT_LIMIT and previous.is_dir():
            failed = root / "app.failed"
            if failed.exists():
                import shutil
                shutil.rmtree(failed, ignore_errors=True)
            os.replace(root / "app", failed)
            os.replace(previous, root / "app")
            print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] 새 버전 {state['pendingRelease']}이(가) 계속 실패해 이전 버전으로 되돌립니다.",
                  flush=True)
            state.update(failedRelease=state["pendingRelease"], failedAt=time.time(), pendingRelease=None, boots=0)
        temp = state_path.with_suffix(".tmp")
        temp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        os.replace(temp, state_path)

    app_dir = root / "app"
    os.chdir(app_dir)
    os.execv(sys.executable, [sys.executable, str(app_dir / "api.py")])


if __name__ == "__main__":
    main()
