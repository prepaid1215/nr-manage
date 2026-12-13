#!/bin/bash
# NRC Sync 맥 설치(맥북·맥미니 공통). 터미널에 아래 한 줄을 붙여 넣어 실행한다.
#   curl -fsSL https://raw.githubusercontent.com/prepaid1215/nr-manage/main/v2/sync-client/mac/install.sh | bash
# 다시 실행해도 안전하다(최신 소스로 다시 설치하고, PC 등록·저장 자료(data/)는 그대로 둔다).
#
# 설치 위치: ~/Library/Application Support/NRCSync
#   app/       수집기 소스(v2/sync-client)        venv/  파이썬 가상환경
#   data/      PC 등록·수집 자료                 logs/  nrcsync.log
#   launcher.py  launchd가 실행하는 실행기
# 로그인하면 자동으로 켜지고(LaunchAgent com.nrcsync.agent), 꺼지면 다시 켜진다.
set -euo pipefail

LABEL="com.nrcsync.agent"
ROOT="$HOME/Library/Application Support/NRCSync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
ARCHIVE_URL="https://codeload.github.com/prepaid1215/nr-manage/tar.gz/refs/heads/main"
APP_URL="https://prepaid1215.github.io/nr-manage/v2/frontend/"
PYTHON_VERSION="3.12"

say() { printf '\n▶ %s\n' "$1"; }

if [ "$(uname -s)" != "Darwin" ]; then
  echo "이 설치 스크립트는 macOS 전용입니다." >&2
  exit 1
fi

mkdir -p "$ROOT/bin" "$ROOT/data" "$ROOT/logs" "$HOME/Library/LaunchAgents"

say "1/5 파이썬 도구(uv) 준비"
UV="$ROOT/bin/uv"
if [ ! -x "$UV" ]; then
  # astral.sh 공식 설치기. 맥에 파이썬이 없어도 독립 파이썬을 받아 쓴다(시스템 파이썬·Homebrew를 건드리지 않음).
  curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="$ROOT/bin" UV_NO_MODIFY_PATH=1 sh
fi
"$UV" --version

say "2/5 NRC Sync 소스 내려받기"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL "$ARCHIVE_URL" -o "$TMP/main.tar.gz"
tar -xzf "$TMP/main.tar.gz" -C "$TMP" --exclude '*.exe'
SRC="$(find "$TMP" -maxdepth 3 -type d -path '*/v2/sync-client' | head -n 1)"
if [ -z "$SRC" ] || [ ! -f "$SRC/api.py" ]; then
  echo "소스를 찾지 못했습니다." >&2
  exit 1
fi

say "3/5 파이썬 환경과 구성 요소 설치 (처음에는 몇 분 걸립니다)"
if [ ! -x "$ROOT/venv/bin/python" ]; then
  "$UV" venv --seed --python "$PYTHON_VERSION" "$ROOT/venv"
fi
"$ROOT/venv/bin/python" -m pip install --disable-pip-version-check -q -r "$SRC/mac/requirements-mac.txt"

say "4/5 수집용 브라우저(Chromium) 설치"
"$ROOT/venv/bin/python" -m playwright install chromium

# 실행 중인 NRC Sync를 멈추고 소스를 바꾼다.
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -rf "$ROOT/app.new"
cp -R "$SRC" "$ROOT/app.new"
rm -rf "$ROOT/app.prev"
if [ -d "$ROOT/app" ]; then mv "$ROOT/app" "$ROOT/app.prev"; fi
mv "$ROOT/app.new" "$ROOT/app"
cp "$ROOT/app/mac/launcher.py" "$ROOT/launcher.py"
rm -f "$ROOT/update-state.json"

say "5/5 로그인 시 자동 실행 등록"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$ROOT/venv/bin/python</string>
    <string>$ROOT/launcher.py</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NRCSYNC_HOME</key><string>$ROOT</string>
    <key>PYTHONUNBUFFERED</key><string>1</string>
    <key>PYTHONIOENCODING</key><string>utf-8</string>
    <key>LANG</key><string>ko_KR.UTF-8</string>
  </dict>
  <key>WorkingDirectory</key><string>$ROOT/app</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$ROOT/logs/nrcsync.log</string>
  <key>StandardErrorPath</key><string>$ROOT/logs/nrcsync.log</string>
</dict>
</plist>
PLIST
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl enable "gui/$(id -u)/$LABEL" 2>/dev/null || true

# 켜졌는지 확인한다(최대 60초).
for _ in $(seq 1 30); do
  if curl -fs http://127.0.0.1:5050/health >/dev/null 2>&1; then
    VERSION="$(curl -fs http://127.0.0.1:5050/health | "$ROOT/venv/bin/python" -c 'import json,sys; print(json.load(sys.stdin).get("collectorVersion",""))')"
    printf '\n✅ NRC Sync(%s)가 켜졌습니다. 로그인하면 자동으로 켜지고, 30분마다 새 버전을 확인합니다.\n' "$VERSION"
    echo "   이제 Chrome에서 관리 앱 > 설정 > 수집 PC > '이 PC 자동 등록'을 눌러 이 맥을 등록하세요."
    echo "   (Chrome이 '로컬 네트워크 접근'을 물으면 허용해 주세요. Safari 대신 Chrome을 권장합니다.)"
    open -a "Google Chrome" "$APP_URL" 2>/dev/null || open "$APP_URL"
    exit 0
  fi
  sleep 2
done
echo "⚠️ NRC Sync가 아직 응답하지 않습니다. 로그를 확인해 주세요: $ROOT/logs/nrcsync.log" >&2
tail -n 30 "$ROOT/logs/nrcsync.log" 2>/dev/null || true
exit 1
