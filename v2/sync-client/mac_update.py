"""맥 NRC Sync 자동 업데이트(소스 방식).

맥 설치본(mac/install.sh)은 EXE가 아니라 소스(app/) + 파이썬 가상환경(venv/)으로 돈다.
30분마다 GitHub main의 sync_version.py에서 APP_RELEASE를 읽어, 지금보다 크면
  1) main 압축본에서 v2/sync-client만 app.new/로 풀고
  2) 필요한 패키지를 설치하고(requirements-mac.txt가 바뀐 경우)
  3) 새 코드가 import되는지 확인한 뒤
  4) 수집·메모장 작업이 끝나기를 기다렸다가 app/ ↔ app.new/를 바꾸고 프로세스를 끝낸다.
launchd(KeepAlive)가 launcher.py로 다시 켜며, 새 버전이 켜지자마자 계속 죽으면 launcher가 이전 버전(app.prev/)으로 되돌린다.
installer/version.json의 "disabled": true는 Windows와 똑같이 업데이트를 멈춘다.
"""

import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import time
import urllib.request
from pathlib import Path

from platform_paths import data_root
from sync_version import APP_RELEASE, COLLECTOR_VERSION
from work_guard import ACTIVITY

REPO_RAW = "https://raw.githubusercontent.com/prepaid1215/nr-manage/main/v2/sync-client/"
VERSION_URL = REPO_RAW + "sync_version.py"
MANIFEST_URL = REPO_RAW + "installer/version.json"
ARCHIVE_URL = "https://codeload.github.com/prepaid1215/nr-manage/tar.gz/refs/heads/main"
SOURCE_PREFIX = "v2/sync-client/"
CHECK_SECONDS = 30 * 60
MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
STATE_FILE = "update-state.json"
# 새 코드가 이것들을 import하지 못하면 바꾸지 않는다(api.py는 import만으로 서버 준비를 하므로 제외).
SMOKE_MODULES = ("platform_paths", "sync_version", "work_guard", "scraper", "queue_worker", "mac_update")


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def write_json(path, data):
    path = Path(path)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def parse_release(text):
    """sync_version.py 내용에서 (APP_RELEASE, COLLECTOR_VERSION)을 읽는다. 없으면 ValueError."""
    release = re.search(r"^APP_RELEASE\s*=\s*(\d+)\s*$", text, re.M)
    version = re.search(r'^COLLECTOR_VERSION\s*=\s*"([^"]+)"\s*$', text, re.M)
    if not release or not version:
        raise ValueError("원격 버전 정보를 읽지 못했습니다.")
    return int(release.group(1)), version.group(1)


def http_get(url, limit=MAX_ARCHIVE_BYTES, timeout=60):
    request = urllib.request.Request(url, headers={"User-Agent": "NRCSync-mac", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("내려받은 파일이 너무 큽니다.")
    return data


def extract_sync_client(archive_bytes, destination):
    """main 압축본에서 v2/sync-client/ 아래 일반 파일만 destination에 푼다. 경로 탈출·링크는 건너뛴다."""
    destination = Path(destination)
    if destination.exists():
        shutil.rmtree(destination)
    destination.mkdir(parents=True)
    count = 0
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as archive:
        for member in archive.getmembers():
            parts = member.name.split("/", 1)
            if len(parts) < 2 or not parts[1].startswith(SOURCE_PREFIX) or not member.isfile():
                continue
            relative = parts[1][len(SOURCE_PREFIX):]
            if not relative or relative.startswith("/") or ".." in Path(relative).parts:
                continue
            # 수집에 필요 없는 큰 파일(Windows EXE)은 받지 않는다.
            if relative.startswith("installer/") and relative.endswith(".exe"):
                continue
            target = destination / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            source = archive.extractfile(member)
            with open(target, "wb") as handle:
                shutil.copyfileobj(source, handle)
            count += 1
    if not (destination / "sync_version.py").is_file() or not (destination / "api.py").is_file():
        raise ValueError("압축본에 수집기 소스가 없습니다.")
    return count


class MacSourceUpdater:
    """UpdateManager(Windows EXE)와 같은 모양(snapshot/wake/start)의 맥용 업데이트 관리자."""

    def __init__(self, root=None, python=None, gate=ACTIVITY, get=http_get, run=subprocess.run, exit_process=os._exit):
        self.root = Path(root or data_root())
        self.app_dir = self.root / "app"
        self.python = python or sys.executable
        self.gate, self.get, self.run, self.exit_process = gate, get, run, exit_process
        self._wake = threading.Event()
        self._lock = threading.Lock()
        self._status = {"status": "idle", "currentRelease": APP_RELEASE, "currentVersion": COLLECTOR_VERSION,
                        "platform": "mac"}

    def enabled(self):
        return self.app_dir.is_dir() and (self.root / "venv").is_dir()

    def snapshot(self):
        with self._lock:
            return {**self._status, "enabled": self.enabled(), "activeTasks": self.gate.active}

    def status(self, state, message, **values):
        with self._lock:
            self._status.update(status=state, message=message, **values)

    def wake(self):
        self._wake.set()

    def mark_started(self):
        """새 버전이 정상으로 켜졌으면(launcher가 남긴) 확인 대기 표시를 지운다."""
        path = self.root / STATE_FILE
        state = read_json(path)
        if state.get("pendingRelease") == APP_RELEASE:
            state.update(pendingRelease=None, boots=0, installedRelease=APP_RELEASE, installedAt=time.time())
            write_json(path, state)

    def _install_requirements(self, new_dir):
        old = self.app_dir / "mac" / "requirements-mac.txt"
        new = new_dir / "mac" / "requirements-mac.txt"
        if not new.is_file() or (old.is_file() and old.read_bytes() == new.read_bytes()):
            return
        self.status("installing", "새 버전에 필요한 구성 요소를 설치하는 중입니다.")
        self.run([self.python, "-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", str(new)],
                 check=True, timeout=900)

    def _smoke_test(self, new_dir):
        code = ("import sys; sys.path.insert(0, sys.argv[1]); "
                + "; ".join(f"import {name}" for name in SMOKE_MODULES))
        env = {**os.environ, "NRCSYNC_HOME": str(self.root)}
        self.run([self.python, "-c", code, str(new_dir)], check=True, timeout=120, cwd=str(new_dir), env=env,
                 capture_output=True)

    def check_once(self):
        if not self.enabled():
            self.status("not_installed", "맥 설치 스크립트로 설치한 경우에만 자동 업데이트를 사용합니다.")
            return False
        self.status("checking", "새 버전을 확인하는 중입니다.", lastChecked=time.time())
        try:
            manifest = json.loads(self.get(MANIFEST_URL, limit=1024 * 1024))
        except Exception:
            manifest = {}
        if isinstance(manifest, dict) and manifest.get("disabled"):
            self.status("paused", "수집기 배포를 점검 중입니다. 현재 버전을 유지합니다.")
            return False
        release, version = parse_release(self.get(VERSION_URL, limit=64 * 1024).decode("utf-8"))
        if release <= APP_RELEASE:
            self.status("current", "최신 버전입니다.")
            return False
        state = read_json(self.root / STATE_FILE)
        if state.get("failedRelease") == release and time.time() - state.get("failedAt", 0) < 86400:
            self.status("deferred", "실패한 버전의 재시도를 미뤘습니다. 기존 버전으로 계속 실행합니다.")
            return False

        self.status("downloading", "새 버전을 내려받는 중입니다.", latestVersion=version)
        new_dir = self.root / "app.new"
        extract_sync_client(self.get(ARCHIVE_URL), new_dir)
        downloaded, _ = parse_release((new_dir / "sync_version.py").read_text(encoding="utf-8"))
        if downloaded < release:
            shutil.rmtree(new_dir, ignore_errors=True)
            raise ValueError("내려받은 소스가 아직 이전 버전입니다. 다음에 다시 확인합니다.")
        try:
            self._install_requirements(new_dir)
            self._smoke_test(new_dir)
        except Exception:
            shutil.rmtree(new_dir, ignore_errors=True)
            write_json(self.root / STATE_FILE, {**state, "failedRelease": release, "failedAt": time.time()})
            raise

        self.status("waiting", "수집 또는 메모장 작업이 끝나면 업데이트합니다.")
        if not self.gate.pause():
            self.status("deferred", "실행 중인 작업이 있어 다음에 업데이트합니다.")
            return False
        try:
            self.status("applying", "업데이트를 적용하는 중입니다.")
            previous = self.root / "app.prev"
            shutil.rmtree(previous, ignore_errors=True)
            os.replace(self.app_dir, previous)
            os.replace(new_dir, self.app_dir)
            launcher = self.app_dir / "mac" / "launcher.py"
            if launcher.is_file():
                shutil.copy2(launcher, self.root / "launcher.py")
            write_json(self.root / STATE_FILE, {**state, "pendingRelease": downloaded, "fromRelease": APP_RELEASE,
                                                "boots": 0, "appliedAt": time.time()})
            print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] 맥 업데이트 적용: {APP_RELEASE} → {downloaded}. 다시 시작합니다.",
                  flush=True)
            self.exit_process(0)  # launchd가 launcher.py로 새 버전을 다시 켠다.
            return True
        finally:
            self.gate.resume()

    def start(self, initial_delay=15):
        def confirm():
            # 1분 넘게 살아 있으면 새 버전이 정상으로 켜진 것으로 본다(launcher의 되돌리기 판단용).
            time.sleep(60)
            self.mark_started()

        def loop():
            self._wake.wait(initial_delay)
            while True:
                self._wake.clear()
                try:
                    self.check_once()
                except Exception as failure:
                    detail = f"{type(failure).__name__}: {str(failure)[:200]}"
                    self.status("error", "업데이트를 확인하지 못했습니다. 기존 버전으로 계속 실행합니다.", detail=detail)
                    print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] 맥 자동 업데이트 확인 실패: {detail}", flush=True)
                self._wake.wait(CHECK_SECONDS)
        threading.Thread(target=confirm, daemon=True, name="nrc-mac-update-confirm").start()
        threading.Thread(target=loop, daemon=True, name="nrc-mac-update").start()
