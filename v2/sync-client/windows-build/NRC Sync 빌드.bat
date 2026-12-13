@echo off
chcp 65001 >nul
echo NRC Sync 새 버전을 빌드하고 Defender로 검사합니다. 10~20분 걸릴 수 있습니다. 창을 닫지 마세요.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-nrcsync.ps1"
echo.
pause
