#!/bin/bash
# NRC Sync 맥 제거. 자동 실행을 끄고 프로그램을 지운다.
#   curl -fsSL https://raw.githubusercontent.com/prepaid1215/nr-manage/main/v2/sync-client/mac/uninstall.sh | bash
# PC 등록 자료(data/)는 남겨 둔다. 완전히 지우려면 마지막 안내 명령을 직접 실행한다.
# 관리 앱의 수집 PC 목록에서 이 맥을 등록 해제하는 것은 앱에서 따로 한다.
set -uo pipefail

LABEL="com.nrcsync.agent"
ROOT="$HOME/Library/Application Support/NRCSync"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
rm -rf "$ROOT/app" "$ROOT/app.prev" "$ROOT/app.new" "$ROOT/app.failed" "$ROOT/venv" "$ROOT/bin" "$ROOT/launcher.py"
echo "✅ NRC Sync를 껐고 프로그램을 지웠습니다."
echo "   등록 자료까지 모두 지우려면: rm -rf \"$ROOT\""
