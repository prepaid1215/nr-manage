"""운영체제별 NRC Sync 저장 위치.

Windows: %LOCALAPPDATA%\\NRCSync (EXE 설치 위치, 기존과 같음)
macOS:   ~/Library/Application Support/NRCSync (mac/install.sh가 만든다)
NRCSYNC_HOME 환경 변수가 있으면 그 위치를 쓴다. 맥 설치본은 launchd가 이 값을 넣어 실행한다.
"""

import os
import sys
from pathlib import Path


def data_root() -> Path:
    override = os.environ.get("NRCSYNC_HOME")
    if override:
        return Path(override)
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "NRCSync"
    return Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "NRCSync"


def is_mac_install() -> bool:
    """mac/install.sh로 설치되어 launchd로 실행 중인 맥 NRC Sync인지."""
    return sys.platform == "darwin" and bool(os.environ.get("NRCSYNC_HOME"))
